import type {
  ItemKind,
  Prisma,
  ProcessingStatus,
  SourceType,
} from "@prisma/client";
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import posthog from "posthog-js";
import { useCallback, useEffect } from "react";
import { toast } from "sonner";
import type { SimilarImagesResponse } from "@/app/api/v1/items/[id]/similar/route";
import { api } from "./api-client";
import { itemQueryKey } from "./items/use-item";
import { savedItemToastId, viewSavedItemAction } from "./items/view-saved-item";
import {
  chunk,
  DEFAULT_PAGE_SIZE,
  MAX_ITEM_IDS_PER_REQUEST,
} from "./pagination";
import type { SearchResponse } from "./search/api";
import { parseSearchParams } from "./search/types";
import { hasSearchCriteria } from "./search/use-search-results";
import type { Item, SearchItem } from "./types/item";

type ItemMeta = Prisma.JsonValue;

// Query key constants for consistent invalidation
export const ITEMS_QUERY_KEY = ["items"] as const;
/** The user's home feed rules (see `useHomeFeed`) */
export const HOME_FEED_QUERY_KEY = ["user", "home-feed"] as const;

/**
 * Returns a stable callback that invalidates all items queries in the React Query cache.
 * This refetches every loaded page of the list, so after a change to one known
 * item prefer {@link useReplaceCachedItem}, {@link useRemoveCachedItem} or
 * {@link useRefreshCachedItems}.
 */
export function useInvalidateItems() {
  const queryClient = useQueryClient();
  // Fire-and-forget: callers never await the refetch
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ITEMS_QUERY_KEY });
    invalidateHomeFeed(queryClient);
  }, [queryClient]);
}

type ItemsByIdResponse = { items: Item[] };

/** A cached paginated list: the full items list or a search's results */
type CachedPages<T extends Item> = InfiniteData<{ items: T[]; total?: number }>;

/** Prefix of every search's results (`searchResultsQueryKey`) */
const SEARCH_RESULTS_KEY = ["items", "search"] as const;

/**
 * Rewrites one item wherever it appears in a cached list; `null` drops it and
 * counts it out of the first page's `total`. Returns the same object when the
 * item isn't there, so untouched queries don't re-render.
 */
function patchPages<T extends Item>(
  data: CachedPages<T> | undefined,
  itemId: string,
  patch: (item: T) => T | null,
): CachedPages<T> | undefined {
  if (!data) return data;
  let removed = 0;
  const pages = data.pages.map((page) => {
    if (!page.items.some(({ id }) => id === itemId)) return page;
    const items = page.items.flatMap((item) => {
      if (item.id !== itemId) return [item];
      const next = patch(item);
      if (next === null) removed++;
      return next === null ? [] : [next];
    });
    return { ...page, items };
  });
  if (pages.every((page, i) => page === data.pages[i])) return data;
  const [first] = pages;
  if (removed > 0 && first.total !== undefined) {
    pages[0] = { ...first, total: Math.max(0, first.total - removed) };
  }
  return { ...data, pages };
}

/** Whether `cached` was written after `fresh`, e.g. a slow response landing late */
/** Whether `cached` was saved after `fresh`, so `fresh` is a stale copy */
export function isNewer(cached: Item, fresh: Item) {
  return (
    cached.updatedAt !== undefined &&
    fresh.updatedAt !== undefined &&
    Date.parse(cached.updatedAt) > Date.parse(fresh.updatedAt)
  );
}

/**
 * Runs a cache patch now, and again whenever an items query that was already
 * fetching lands: an infinite query rebuilds its pages from the data it had
 * when the fetch started (a load-more, or a refetch of every page), so its
 * result would otherwise undo the patch.
 */
function patchNowAndAfterFetches(queryClient: QueryClient, patch: () => void) {
  patch();
  if (queryClient.isFetching({ queryKey: ITEMS_QUERY_KEY }) === 0) return;
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.query.queryKey[0] !== "items") return;
    const { action } = event;
    // Its own writes (setQueryData) are `manual`; skip them, or it would loop
    if (action.type === "success" && !action.manual) patch();
    if (queryClient.isFetching({ queryKey: ITEMS_QUERY_KEY }) === 0) {
      unsubscribe();
    }
  });
}

/** The kinds the home feed hides, as loaded by `useHomeFeed` */
function homeHiddenKinds(queryClient: QueryClient): ItemKind[] {
  return (
    queryClient.getQueryData<{ hiddenKinds: ItemKind[] }>(HOME_FEED_QUERY_KEY)
      ?.hiddenKinds ?? []
  );
}

/** Its hidden-items count changes whenever items are added, removed or classified */
function invalidateHomeFeed(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: HOME_FEED_QUERY_KEY });
}

type ReplacedItemListener = (item: Item) => void;
const replacedItemListeners = new Set<ReplacedItemListener>();

function replaceCachedItem(queryClient: QueryClient, item: Item) {
  // Reassigned from a hidden kind to a shown one: the home list dropped it, so
  // only a refetch puts it back in its place
  const hiddenKinds = homeHiddenKinds(queryClient);
  const before = queryClient.getQueryData<Item>(itemQueryKey(item.id))?.kind;
  patchNowAndAfterFetches(queryClient, () =>
    writeCachedItem(queryClient, item),
  );
  for (const listener of replacedItemListeners) listener(item);
  // After the patch, whose write would otherwise mark the list fresh again
  if (
    before &&
    hiddenKinds.includes(before) &&
    !(item.kind && hiddenKinds.includes(item.kind))
  ) {
    void queryClient.invalidateQueries({ queryKey: ITEMS_QUERY_KEY });
  }
}

function removeCachedItem(queryClient: QueryClient, itemId: string) {
  patchNowAndAfterFetches(queryClient, () =>
    dropCachedItem(queryClient, itemId),
  );
}

function writeCachedItem(queryClient: QueryClient, item: Item) {
  const hiddenKinds = homeHiddenKinds(queryClient);
  queryClient.setQueryData<CachedPages<Item>>(ITEMS_QUERY_KEY, (old) =>
    patchPages(old, item.id, (cached) => {
      if (isNewer(cached, item)) return cached;
      // Classified (or reassigned) as a kind the home feed hides: it leaves the
      // full list, as it would on a reload. Search results keep it
      return item.kind && hiddenKinds.includes(item.kind) ? null : item;
    }),
  );
  // Search results keep their match reasons
  queryClient.setQueriesData<CachedPages<SearchItem>>(
    { queryKey: SEARCH_RESULTS_KEY },
    (old) =>
      patchPages(old, item.id, (cached) =>
        isNewer(cached, item) ? cached : { ...cached, ...item },
      ),
  );
  queryClient.setQueryData<Item>(itemQueryKey(item.id), (old) =>
    old && !isNewer(old, item) ? item : old,
  );
}

function dropCachedItem(queryClient: QueryClient, itemId: string) {
  queryClient.setQueryData<CachedPages<Item>>(ITEMS_QUERY_KEY, (old) =>
    patchPages(old, itemId, () => null),
  );
  queryClient.setQueriesData<CachedPages<SearchItem>>(
    { queryKey: SEARCH_RESULTS_KEY },
    (old) => patchPages(old, itemId, () => null),
  );
  // Other items' "similar images" strips
  queryClient.setQueriesData<SimilarImagesResponse>(
    { predicate: ({ queryKey }) => queryKey[2] === "similar" },
    (old) =>
      old?.items.some(({ id }) => id === itemId)
        ? { ...old, items: old.items.filter(({ id }) => id !== itemId) }
        : old,
  );
  // Its own detail, similar images and highlights
  queryClient.removeQueries({ queryKey: ["items", itemId] });
}

/**
 * A change can move an item into or out of a search (e.g. a tag removed under a
 * `@tag:` filter), which only the server can decide: refetch the search on
 * screen, and mark the others stale.
 */
function invalidateSearchResults(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: SEARCH_RESULTS_KEY });
}

/**
 * Returns a stable callback that writes an item the API just returned (e.g. a
 * PATCH response) into every cached copy of it: the list, search results and
 * its detail. The grid updates at once, without refetching every loaded page.
 * A copy written after this one is kept.
 */
export function useReplaceCachedItem() {
  const queryClient = useQueryClient();
  return useCallback(
    (item: Item) => {
      replaceCachedItem(queryClient, item);
      invalidateSearchResults(queryClient);
    },
    [queryClient],
  );
}

/**
 * Calls `listener` with every item written into the caches by
 * {@link useReplaceCachedItem} or {@link useRefreshCachedItems}, for lists kept
 * outside React Query (a room's local items) that would otherwise keep showing
 * the old copy, e.g. a stale read badge or processing status. Skip a copy older
 * than yours with {@link isNewer}, as the caches do. Pass a stable callback.
 */
export function useOnReplacedCachedItem(listener: ReplacedItemListener) {
  useEffect(() => {
    replacedItemListeners.add(listener);
    return () => {
      replacedItemListeners.delete(listener);
    };
  }, [listener]);
}

/**
 * Returns a stable callback that drops a deleted item from every cache that
 * holds it, so its tile leaves the grid at once and the counts drop by one.
 */
export function useRemoveCachedItem() {
  const queryClient = useQueryClient();
  return useCallback(
    (itemId: string) => {
      removeCachedItem(queryClient, itemId);
      invalidateHomeFeed(queryClient);
    },
    [queryClient],
  );
}

/**
 * Returns a stable callback that refetches just the given items
 * (`GET /api/v1/items?ids=`) and writes them into the caches, dropping any that
 * no longer exist. For changes whose response isn't the item (retry, reassign,
 * location edits) and for the processing poll. When a fetch fails it falls
 * back to refetching the whole list, and resolves `false` so a caller can also
 * try again.
 */
export function useRefreshCachedItems() {
  const queryClient = useQueryClient();
  return useCallback(
    async (itemIds: string[]): Promise<boolean> => {
      const results = await Promise.allSettled(
        chunk(itemIds, MAX_ITEM_IDS_PER_REQUEST).map(async (ids) => {
          const { items } = await api.get<ItemsByIdResponse>(
            `/api/v1/items?ids=${encodeURIComponent(ids.join(","))}`,
          );
          for (const item of items) replaceCachedItem(queryClient, item);
          const found = new Set(items.map(({ id }) => id));
          for (const id of ids) {
            if (!found.has(id)) removeCachedItem(queryClient, id);
          }
        }),
      );
      invalidateSearchResults(queryClient);
      invalidateHomeFeed(queryClient);
      const ok = results.every(({ status }) => status === "fulfilled");
      if (!ok)
        void queryClient.invalidateQueries({ queryKey: ITEMS_QUERY_KEY });
      return ok;
    },
    [queryClient],
  );
}

/** Waits before each re-check when a created item isn't in the list yet */
export const CREATED_ITEM_RETRY_DELAYS_MS = [500, 1500, 4000];

/**
 * Returns a stable callback for after creating an item. The item joins the
 * grid only where it belongs: on the full list it goes first (scrolling there),
 * unless the home feed hides its kind; under a search the refreshed results
 * decide. After adding it, it re-checks until it's still there, so the grid
 * can't silently miss it until a reload — the fetch can fail, or a list
 * refetch already in flight can land without it. If it never shows up, reports
 * it. When the item won't show in the view on screen, the save's toast (see
 * `savedItemToastId`) says so.
 */
export function useRevealCreatedItem() {
  const queryClient = useQueryClient();
  return useCallback(
    async (itemId: string): Promise<void> => {
      const searching = hasSearchCriteria(
        parseSearchParams(new URLSearchParams(window.location.search)),
      );
      const hiddenKinds = await loadHomeHiddenKinds(queryClient);
      // No list loaded counts as listed: its first fetch includes the item
      // (or leaves it out, when its kind is hidden from home)
      const isListed = () =>
        queryClient
          .getQueryData<InfiniteData<ItemsPageResponse>>(ITEMS_QUERY_KEY)
          ?.pages.some((page) => page.items.some(({ id }) => id === itemId)) ??
        true;
      let hiddenKind: ItemKind | null = null;
      for (let attempt = 0; ; attempt++) {
        if (hiddenKind || isListed()) break;
        const delay = CREATED_ITEM_RETRY_DELAYS_MS[attempt];
        if (delay === undefined) {
          posthog.captureException(
            new Error("Created item missing from the items list"),
            { itemId },
          );
          return;
        }
        try {
          const {
            items: [item],
          } = await api.get<ItemsByIdResponse>(`/api/v1/items?ids=${itemId}`);
          if (item?.kind && hiddenKinds.includes(item.kind)) {
            // Saved, but the home list leaves it out like on any reload
            hiddenKind = item.kind;
            invalidateHomeFeed(queryClient);
            break;
          }
          if (item) {
            prependToList(queryClient, item);
            invalidateSearchResults(queryClient);
          }
        } catch {
          // Tried again after the delay
        }
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      if (searching) {
        if ((await isInActiveSearch(queryClient, itemId)) === false) {
          noteWhereSaved(itemId, "Not shown in these search results");
        }
        return;
      }
      if (hiddenKind) {
        noteWhereSaved(itemId, "Hidden from home by your home feed settings");
        return;
      }
      // The new item went first in the full list, so bring the top into view
      const reduceMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    },
    [queryClient],
  );
}

/**
 * The kinds home hides, loading them first when they aren't yet: unloaded
 * rules aren't "nothing hidden". A failed load counts as nothing hidden
 */
async function loadHomeHiddenKinds(
  queryClient: QueryClient,
): Promise<ItemKind[]> {
  const settings = await queryClient
    .ensureQueryData<{ hiddenKinds: ItemKind[] }>({
      queryKey: HOME_FEED_QUERY_KEY,
      queryFn: () => api.get("/api/v1/user/home-feed"),
    })
    .catch(() => null);
  return settings?.hiddenKinds ?? [];
}

/**
 * Returns a stable callback for a save made away from the dashboard, which
 * then opens home without the reveal: when home hides the new item's kind,
 * its save toast says so. A link has no kind until processing ends, so a
 * link save stays as it is.
 */
export function useNoteIfHiddenFromHome() {
  const queryClient = useQueryClient();
  return useCallback(
    async (itemId: string): Promise<void> => {
      const hiddenKinds = await loadHomeHiddenKinds(queryClient);
      if (hiddenKinds.length === 0) return;
      try {
        const {
          items: [item],
        } = await api.get<ItemsByIdResponse>(`/api/v1/items?ids=${itemId}`);
        if (item?.kind && hiddenKinds.includes(item.kind)) {
          noteWhereSaved(itemId, "Hidden from home by your home feed settings");
        }
      } catch {
        // Only the toast's extra line is lost
      }
    },
    [queryClient],
  );
}

/**
 * Adds why the new item isn't on screen under its save toast, keeping that
 * toast's own title ("URL added — processing in background" and the like)
 */
function noteWhereSaved(itemId: string, description: string) {
  const id = savedItemToastId(itemId);
  const saved = toast.getHistory().find((t) => t.id === id);
  const title = saved && "title" in saved ? saved.title : undefined;
  toast.success(typeof title === "function" ? title() : (title ?? "Saved"), {
    id,
    description,
    action: viewSavedItemAction(itemId),
  });
}

/**
 * Whether the search on screen lists the item, once refetched: null when it
 * can't tell (no search loaded, or more pages the item could rank onto)
 */
async function isInActiveSearch(
  queryClient: QueryClient,
  itemId: string,
): Promise<boolean | null> {
  await queryClient.refetchQueries({
    queryKey: SEARCH_RESULTS_KEY,
    type: "active",
  });
  const [query] = queryClient
    .getQueryCache()
    .findAll({ queryKey: SEARCH_RESULTS_KEY, type: "active" });
  const data = query?.state.data as InfiniteData<SearchResponse> | undefined;
  if (!data) return null;
  if (data.pages.some((page) => page.items.some(({ id }) => id === itemId))) {
    return true;
  }
  return data.pages.at(-1)?.cursor ? null : false;
}

/** Puts a just-created item first in the full list (newest `addedAt` sorts first) */
function prependToList(queryClient: QueryClient, item: Item) {
  queryClient.setQueryData<InfiniteData<ItemsPageResponse>>(
    ITEMS_QUERY_KEY,
    (old) => {
      const first = old?.pages[0];
      if (!old || !first) return old;
      if (
        old.pages.some((page) => page.items.some(({ id }) => id === item.id))
      ) {
        return old;
      }
      const pages = [
        {
          ...first,
          items: [item, ...first.items],
          ...(first.total !== undefined && { total: first.total + 1 }),
        },
        ...old.pages.slice(1),
      ];
      return { ...old, pages };
    },
  );
}

// Response type for paginated items
type ItemsPageResponse = {
  items: Item[];
  cursor: string | null;
  hasMore: boolean;
  total?: number;
};

// Initial data type for SSR hydration
type ItemsInitialData = {
  items: Item[];
  cursor: string | null;
  hasMore: boolean;
  total: number;
};

/**
 * Infinite query hook for paginated items list.
 * Supports SSR hydration via ssrData prop.
 */
export function useItemsInfinite(ssrData?: ItemsInitialData) {
  return useInfiniteQuery({
    queryKey: ITEMS_QUERY_KEY,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams();
      if (pageParam) params.set("cursor", pageParam);
      params.set("limit", String(DEFAULT_PAGE_SIZE));
      const url = `/api/v1/items${params.toString() ? `?${params.toString()}` : ""}`;
      return api.get<ItemsPageResponse>(url);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? lastPage.cursor : undefined,
    initialData:
      ssrData !== undefined
        ? {
            pages: [ssrData],
            pageParams: [null],
          }
        : undefined,
  });
}

/**
 * Returns a stable callback that patches a single note item's content directly
 * in the items cache — no refetch. Use after saving a note edit so the grid
 * card and a re-opened detail view reflect the change without reloading every
 * loaded page from the API.
 */
export function useUpdateCachedNoteContent() {
  const queryClient = useQueryClient();
  return useCallback(
    (itemId: string, content: string) => {
      queryClient.setQueryData<InfiniteData<ItemsPageResponse>>(
        ITEMS_QUERY_KEY,
        (old) =>
          old
            ? {
                ...old,
                pages: old.pages.map((page) => ({
                  ...page,
                  items: page.items.map((item) =>
                    item.id === itemId && item.noteDetails
                      ? {
                          ...item,
                          noteDetails: { ...item.noteDetails, content },
                        }
                      : item,
                  ),
                })),
              }
            : old,
      );
    },
    [queryClient],
  );
}

/**
 * Returns a stable callback that patches a single item's title directly in the
 * items cache — no refetch. Use after a rename so the grid card (which derives
 * its name from the cached item) updates instantly, the same way the per-card
 * dialog used to update its tile via shared state. Also patches the single-item
 * detail cache so reopening an off-grid item (resolved via {@link useItem})
 * shows the new title rather than a stale one.
 */
export function useUpdateCachedItemTitle() {
  const queryClient = useQueryClient();
  return useCallback(
    (itemId: string, title: string) => {
      queryClient.setQueryData<InfiniteData<ItemsPageResponse>>(
        ITEMS_QUERY_KEY,
        (old) =>
          old
            ? {
                ...old,
                pages: old.pages.map((page) => ({
                  ...page,
                  items: page.items.map((item) =>
                    item.id === itemId ? { ...item, title } : item,
                  ),
                })),
              }
            : old,
      );
      queryClient.setQueryData<Item>(itemQueryKey(itemId), (old) =>
        old ? { ...old, title } : old,
      );
    },
    [queryClient],
  );
}

// Example usage patterns for your API routes

/**
 * Generic React Query wrapper for GET requests.
 * Uses the URL as the query key, so identical URLs share a cache entry.
 *
 * @param url - The API endpoint to fetch.
 * @param options - Optional React Query settings (enabled, staleTime, cacheTime).
 */
export function useApiQuery<T>(
  url: string,
  options?: {
    enabled?: boolean;
    staleTime?: number;
    cacheTime?: number;
  },
) {
  return useQuery<T>({
    queryKey: [url],
    enabled: options?.enabled,
    staleTime: options?.staleTime,
    gcTime: options?.cacheTime,
  });
}

/**
 * Generic React Query mutation wrapper.
 * Automatically invalidates the specified query keys on success so dependent
 * queries refetch fresh data.
 *
 * @param mutationFn - The async function that performs the API call.
 * @param options - Callbacks and an optional list of query keys to invalidate on success.
 */
export function useApiMutation<TData = unknown, TVariables = unknown>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  options?: {
    onSuccess?: (data: TData, variables: TVariables) => void;
    onError?: (error: Error, variables: TVariables) => void;
    invalidateQueries?: string[];
  },
) {
  const queryClient = useQueryClient();

  return useMutation<TData, Error, TVariables>({
    mutationFn,
    onSuccess: (data, variables) => {
      // Invalidate specified queries to refetch fresh data
      if (options?.invalidateQueries) {
        options.invalidateQueries.forEach((queryKey) => {
          void queryClient.invalidateQueries({ queryKey: [queryKey] });
        });
      }
      options?.onSuccess?.(data, variables);
    },
    onError: options?.onError,
  });
}

// Example domain-specific hooks (replace with your actual API routes)

/** Fetches the authenticated user's profile. */
export function useUserProfile() {
  return useApiQuery<{ id: string; email: string; name?: string }>(
    "/api/v1/user/profile",
  );
}

/** Fetches all items for the authenticated user. */
export function useItems() {
  return useApiQuery<
    Array<{
      id: string;
      userId: string;
      kind: ItemKind | null;
      processingStatus: ProcessingStatus;
      fileKey: string | null;
      meta: ItemMeta | null;
      sourceType: SourceType | null;
      createdAt: string;
      updatedAt: string;
    }>
  >("/api/v1/items");
}

/** Creates a new item and invalidates the items query cache. */
export function useCreateItem() {
  return useApiMutation<
    { id: string },
    {
      kind?: ItemKind;
      fileKey?: string;
      meta?: ItemMeta;
      sourceType?: SourceType;
    }
  >((data) => api.post("/api/v1/items", data), {
    invalidateQueries: ["/api/v1/items"],
  });
}

/** Deletes an item and invalidates the items query cache. */
export function useDeleteItem() {
  return useApiMutation<void, { id: string }>(
    ({ id }) => api.delete(`/api/v1/items/${id}`),
    {
      invalidateQueries: ["/api/v1/items"],
    },
  );
}
