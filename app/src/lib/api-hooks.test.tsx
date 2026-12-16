import {
  type InfiniteData,
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import posthog from "posthog-js";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api-client";
import {
  CREATED_ITEM_RETRY_DELAYS_MS,
  HOME_FEED_QUERY_KEY,
  ITEMS_QUERY_KEY,
  useItemsInfinite,
  useNoteIfHiddenFromHome,
  useOnReplacedCachedItem,
  useRefreshCachedItems,
  useRemoveCachedItem,
  useReplaceCachedItem,
  useRevealCreatedItem,
  useUpdateCachedItemTitle,
} from "./api-hooks";
import { highlightsQueryKey } from "./highlights/use-highlights";
import { itemQueryKey } from "./items/use-item";
import type { Item } from "./types/item";

vi.mock("posthog-js", () => ({ default: { captureException: vi.fn() } }));
vi.mock("./api-client", () => ({ api: { get: vi.fn() } }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), getHistory: vi.fn(() => []) },
}));

function makeItem(id: string, title: string): Item {
  return { id, title } as unknown as Item;
}

describe("useUpdateCachedItemTitle", () => {
  it("patches the title in both the list cache and the item-detail cache", () => {
    const client = new QueryClient();
    client.setQueryData<InfiniteData<{ items: Item[] }>>(ITEMS_QUERY_KEY, {
      pages: [{ items: [makeItem("a", "Old A"), makeItem("b", "B")] }],
      pageParams: [null],
    });
    client.setQueryData<Item>(itemQueryKey("a"), makeItem("a", "Old A"));

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useUpdateCachedItemTitle(), {
      wrapper,
    });

    act(() => result.current("a", "New A"));

    const list =
      client.getQueryData<InfiniteData<{ items: Item[] }>>(ITEMS_QUERY_KEY);
    expect(list?.pages[0].items.map((i) => i.title)).toEqual(["New A", "B"]);
    expect(client.getQueryData<Item>(itemQueryKey("a"))?.title).toBe("New A");
  });

  it("no-ops cleanly when the caches are empty", () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(() => useUpdateCachedItemTitle(), {
      wrapper,
    });

    expect(() => act(() => result.current("missing", "x"))).not.toThrow();
    expect(client.getQueryData(itemQueryKey("missing"))).toBeUndefined();
  });
});

describe("useRevealCreatedItem", () => {
  // jsdom doesn't implement scrolling
  const scrollTo = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("scrollTo", scrollTo);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  const page = (...ids: string[]) => ({
    items: ids.map((id) => makeItem(id, id)),
    cursor: null,
    hasMore: false,
    total: ids.length,
  });

  // The dashboard's full list, mounted, plus the reveal callback. `search`
  // mounts a search query whose results list those ids
  function setup({
    showList = true,
    hiddenKinds = [],
    search,
  }: {
    showList?: boolean;
    // null: the rules haven't loaded yet
    hiddenKinds?: string[] | null;
    search?: string[];
  } = {}) {
    const client = new QueryClient({
      // Fresh initial data: no mount fetch, so every api.get is a reveal attempt
      defaultOptions: {
        queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    if (hiddenKinds) client.setQueryData(HOME_FEED_QUERY_KEY, { hiddenKinds });
    const searchQuery = vi.fn(async () => ({
      items: (search ?? []).map((id) => makeItem(id, id)),
      total: search?.length ?? 0,
    }));
    const useRevealUnderSearch = () => {
      useInfiniteQuery({
        queryKey: ["items", "search", "test"],
        queryFn: searchQuery,
        initialPageParam: null,
        getNextPageParam: () => undefined,
        enabled: search !== undefined,
      });
      return useRevealCreatedItem();
    };
    const withList = () => {
      useItemsInfinite(page("old"));
      return useRevealUnderSearch();
    };
    const { result } = renderHook(showList ? withList : useRevealUnderSearch, {
      wrapper,
    });
    const listedIds = () =>
      client
        .getQueryData<InfiniteData<{ items: Item[]; total?: number }>>(
          ITEMS_QUERY_KEY,
        )
        ?.pages.flatMap((p) => p.items.map((i) => i.id));
    return { result, client, listedIds };
  }

  async function reveal(run: () => Promise<void>) {
    vi.useFakeTimers();
    await act(async () => {
      const done = run();
      await vi.runAllTimersAsync();
      await done;
    });
  }

  it("smooth-scrolls to the top, where the new item lands", async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [makeItem("new", "new")] });
    const { result } = setup();

    await reveal(() => result.current("new"));

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  it("keeps the scroll position when search results are showing", async () => {
    // A filter alone counts; an unrelated param (the open item) doesn't
    window.history.replaceState(null, "", "/dashboard?type=image&item=x");
    const { result } = setup({ showList: false });

    await reveal(() => result.current("new"));

    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("scrolls when the URL has only non-search params", async () => {
    window.history.replaceState(null, "", "/dashboard?item=x");
    const { result } = setup({ showList: false });

    await reveal(() => result.current("new"));

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  it("jumps to the top without animating when motion is reduced", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
    }));
    const { result } = setup({ showList: false });

    await reveal(() => result.current("new"));

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });

  it("fetches just the new item and puts it first in the list", async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [makeItem("new", "new")] });
    const { result, client, listedIds } = setup();

    await reveal(() => result.current("new"));

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith("/api/v1/items?ids=new");
    expect(listedIds()).toEqual(["new", "old"]);
    expect(
      client.getQueryData<InfiniteData<{ total: number }>>(ITEMS_QUERY_KEY)
        ?.pages[0].total,
    ).toBe(2);
    expect(posthog.captureException).not.toHaveBeenCalled();
  });

  it("tries again when the fetch fails", async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ items: [makeItem("new", "new")] });
    const { result, listedIds } = setup();

    await reveal(() => result.current("new"));

    expect(api.get).toHaveBeenCalledTimes(2);
    expect(listedIds()).toEqual(["new", "old"]);
    expect(posthog.captureException).not.toHaveBeenCalled();
  });

  it("leaves a hidden kind out of the home list and says so in its toast", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [{ ...makeItem("new", "new"), kind: "document" }],
    });
    const { result, listedIds } = setup({ hiddenKinds: ["document"] });

    await reveal(() => result.current("new"));

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(listedIds()).toEqual(["old"]);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      "Saved",
      expect.objectContaining({
        id: "saved-item-new",
        description: "Hidden from home by your home feed settings",
      }),
    );
    expect(posthog.captureException).not.toHaveBeenCalled();
  });

  it("loads the rules first when they haven't loaded yet", async () => {
    vi.mocked(api.get).mockImplementation(async (url: string) =>
      url === "/api/v1/user/home-feed"
        ? { hiddenKinds: ["document"], hiddenCount: 1 }
        : { items: [{ ...makeItem("new", "new"), kind: "document" }] },
    );
    const { result, listedIds } = setup({ hiddenKinds: null });

    await reveal(() => result.current("new"));

    expect(listedIds()).toEqual(["old"]);
    expect(toast.success).toHaveBeenCalledWith(
      "Saved",
      expect.objectContaining({
        description: "Hidden from home by your home feed settings",
      }),
    );
  });

  it("adds a kind that isn't hidden as usual", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [{ ...makeItem("new", "new"), kind: "image" }],
    });
    const { result, listedIds } = setup({ hiddenKinds: ["document"] });

    await reveal(() => result.current("new"));

    expect(listedIds()).toEqual(["new", "old"]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the save's title and says the search on screen leaves the item out", async () => {
    window.history.replaceState(null, "", "/dashboard?type=image");
    vi.mocked(toast.getHistory).mockReturnValueOnce([
      { id: "saved-item-new", title: "URL added — processing in background" },
    ] as unknown as ReturnType<typeof toast.getHistory>);
    vi.mocked(api.get).mockResolvedValue({ items: [makeItem("new", "new")] });
    const { result } = setup({ search: ["other"] });

    await reveal(() => result.current("new"));

    expect(toast.success).toHaveBeenCalledWith(
      "URL added — processing in background",
      expect.objectContaining({
        id: "saved-item-new",
        description: "Not shown in these search results",
      }),
    );
  });

  it("stays quiet when the search on screen lists the new item", async () => {
    window.history.replaceState(null, "", "/dashboard?type=image");
    vi.mocked(api.get).mockResolvedValue({ items: [makeItem("new", "new")] });
    const { result } = setup({ search: ["new", "other"] });

    await reveal(() => result.current("new"));

    expect(toast.success).not.toHaveBeenCalled();
  });

  it("reports an item that never shows up", async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [] });
    const { result } = setup();

    await reveal(() => result.current("new"));

    // One fetch per wait before the last check
    expect(api.get).toHaveBeenCalledTimes(CREATED_ITEM_RETRY_DELAYS_MS.length);
    expect(posthog.captureException).toHaveBeenCalledTimes(1);
  });

  it("doesn't fetch for a list nothing has loaded", async () => {
    const { result } = setup({ showList: false });

    await reveal(() => result.current("new"));

    expect(api.get).not.toHaveBeenCalled();
    expect(posthog.captureException).not.toHaveBeenCalled();
    // Scrolls even when there's nothing to fetch
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });
});

describe("useNoteIfHiddenFromHome", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  function setup(hiddenKinds: string[]) {
    const client = new QueryClient();
    client.setQueryData(HOME_FEED_QUERY_KEY, { hiddenKinds });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    return renderHook(() => useNoteIfHiddenFromHome(), { wrapper }).result;
  }

  it("adds the hidden-from-home line to a save of a hidden kind", async () => {
    vi.mocked(toast.getHistory).mockReturnValueOnce([
      { id: "saved-item-new", title: "PDF added — reading its pages" },
    ] as unknown as ReturnType<typeof toast.getHistory>);
    vi.mocked(api.get).mockResolvedValue({
      items: [{ ...makeItem("new", "new"), kind: "document" }],
    });
    const note = setup(["document"]);

    await act(() => note.current("new"));

    expect(toast.success).toHaveBeenCalledWith(
      "PDF added — reading its pages",
      expect.objectContaining({
        id: "saved-item-new",
        description: "Hidden from home by your home feed settings",
      }),
    );
  });

  it("leaves a save of a kind home still shows as it is", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [{ ...makeItem("new", "new"), kind: "image" }],
    });
    const note = setup(["document"]);

    await act(() => note.current("new"));

    expect(api.get).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("leaves a link with no kind yet as it is", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [{ ...makeItem("new", "new"), kind: null }],
    });
    const note = setup(["webpage"]);

    await act(() => note.current("new"));

    expect(toast.success).not.toHaveBeenCalled();
  });

  it("doesn't fetch the item when home hides nothing", async () => {
    const note = setup([]);

    await act(() => note.current("new"));

    expect(api.get).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("item cache helpers", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  type Page = { items: Item[]; cursor: string | null; total?: number };
  const item = (
    id: string,
    title: string,
    updatedAt = "2026-01-01T00:00:00Z",
  ) => ({ id, title, updatedAt }) as unknown as Item;
  const searchKey = ["items", "search", { q: "x" }];

  // Two loaded list pages, a search holding "b", and per-item queries
  function setup() {
    const client = new QueryClient();
    client.setQueryData<InfiniteData<Page>>(ITEMS_QUERY_KEY, {
      pages: [
        { items: [item("a", "A")], cursor: "c1", total: 10 },
        { items: [item("b", "B"), item("c", "C")], cursor: null },
      ],
      pageParams: [null, "c1"],
    });
    client.setQueryData(searchKey, {
      pages: [
        {
          items: [{ ...item("b", "B"), match: { reasons: ["tag"] } }],
          total: 3,
        },
      ],
      pageParams: [null],
    });
    client.setQueryData(itemQueryKey("b"), item("b", "B"));
    client.setQueryData(highlightsQueryKey("b"), []);
    client.setQueryData(["items", "a", "similar"], {
      items: [{ id: "b" }, { id: "c" }],
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const hooks = renderHook(
      () => ({
        remove: useRemoveCachedItem(),
        replace: useReplaceCachedItem(),
        refresh: useRefreshCachedItems(),
      }),
      { wrapper },
    ).result;
    const list = () => client.getQueryData<InfiniteData<Page>>(ITEMS_QUERY_KEY);
    const search = () =>
      client.getQueryData<InfiniteData<Page>>(searchKey)?.pages[0];
    return { client, hooks, list, search };
  }

  it("removes a deleted item from every cache and counts it out", () => {
    const { client, hooks, list, search } = setup();

    act(() => hooks.current.remove("b"));

    expect(list()?.pages.map((p) => p.items.map((i) => i.id))).toEqual([
      ["a"],
      ["c"],
    ]);
    // The total lives on the first page, even when the item was on another
    expect(list()?.pages[0].total).toBe(9);
    expect(search()).toMatchObject({ items: [], total: 2 });
    expect(client.getQueryData(itemQueryKey("b"))).toBeUndefined();
    expect(client.getQueryData(highlightsQueryKey("b"))).toBeUndefined();
    expect(client.getQueryData(["items", "a", "similar"])).toEqual({
      items: [{ id: "c" }],
    });
  });

  it("writes an updated item everywhere, keeping search match reasons", () => {
    const { client, hooks, list, search } = setup();

    act(() => hooks.current.replace(item("b", "B2", "2026-01-02T00:00:00Z")));

    expect(list()?.pages[1].items[0].title).toBe("B2");
    expect(search()?.items[0]).toMatchObject({
      title: "B2",
      match: { reasons: ["tag"] },
    });
    expect(client.getQueryData<Item>(itemQueryKey("b"))?.title).toBe("B2");
    // Nothing else is touched
    expect(list()?.pages[0].total).toBe(10);
  });

  it("hands replaced and refreshed items to lists kept outside the cache until they unmount", async () => {
    const { hooks } = setup();
    const listener = vi.fn();
    const room = renderHook(() => useOnReplacedCachedItem(listener));
    const updated = item("z", "Not in any cache", "2026-01-02T00:00:00Z");
    const refreshed = item("y", "Retried", "2026-01-02T00:00:00Z");
    vi.mocked(api.get).mockResolvedValue({ items: [refreshed] });

    act(() => hooks.current.replace(updated));
    // Retry and reassign refresh by id rather than replacing a PATCH response
    await act(async () => {
      await hooks.current.refresh(["y"]);
    });
    expect(listener.mock.calls).toEqual([[updated], [refreshed]]);

    room.unmount();
    act(() => hooks.current.replace(item("z", "Again")));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("drops an item classified as a kind home hides from the full list only", () => {
    const { client, hooks, list, search } = setup();
    client.setQueryData(HOME_FEED_QUERY_KEY, { hiddenKinds: ["document"] });

    act(() =>
      hooks.current.replace({
        ...item("b", "Scan", "2026-01-02T00:00:00Z"),
        kind: "document",
      }),
    );

    expect(list()?.pages.map((p) => p.items.map((i) => i.id))).toEqual([
      ["a"],
      ["c"],
    ]);
    expect(list()?.pages[0].total).toBe(9);
    // The search on screen still matches it
    expect(search()?.items[0]).toMatchObject({ id: "b", title: "Scan" });
  });

  it("refetches the full list when an item's kind stops being hidden", () => {
    const { client, hooks } = setup();
    client.setQueryData(HOME_FEED_QUERY_KEY, { hiddenKinds: ["document"] });
    client.setQueryData(itemQueryKey("b"), {
      ...item("b", "B"),
      kind: "document",
    });

    act(() =>
      hooks.current.replace({
        ...item("b", "B", "2026-01-02T00:00:00Z"),
        kind: "image",
      }),
    );

    expect(client.getQueryState(ITEMS_QUERY_KEY)?.isInvalidated).toBe(true);
  });

  it("keeps a cached copy written after the one arriving", () => {
    const { hooks, list } = setup();

    act(() =>
      hooks.current.replace(item("b", "Newer", "2026-01-03T00:00:00Z")),
    );
    act(() =>
      hooks.current.replace(item("b", "Older", "2026-01-02T00:00:00Z")),
    );

    expect(list()?.pages[1].items[0].title).toBe("Newer");
  });

  it("refreshes just the given items, dropping ones that no longer exist", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [item("a", "A2", "2026-01-02T00:00:00Z")],
    });
    const { hooks, list } = setup();

    let ok = false;
    await act(async () => {
      ok = await hooks.current.refresh(["a", "c"]);
    });

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith("/api/v1/items?ids=a%2Cc");
    expect(ok).toBe(true);
    expect(list()?.pages.map((p) => p.items.map((i) => i.title))).toEqual([
      ["A2"],
      ["B"],
    ]);
  });

  it("reports a refresh that failed and falls back to refetching the list", async () => {
    vi.mocked(api.get).mockRejectedValue(new Error("offline"));
    const { client, hooks, list } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const before = list();

    let ok = true;
    await act(async () => {
      ok = await hooks.current.refresh(["a"]);
    });

    expect(ok).toBe(false);
    expect(list()).toBe(before);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ITEMS_QUERY_KEY });
  });

  it("keeps a delete when a list fetch already in flight lands without it", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const page = (...ids: string[]) => ({
      items: ids.map((id) => item(id, id)),
      cursor: null,
      hasMore: false,
      total: ids.length,
    });
    let respond: (value: unknown) => void = () => {};
    vi.mocked(api.get).mockImplementation(
      () => new Promise((resolve) => (respond = resolve)),
    );
    const { result } = renderHook(
      () => {
        useItemsInfinite(page("a", "b"));
        return useRemoveCachedItem();
      },
      { wrapper },
    );
    const listedIds = () =>
      client
        .getQueryData<InfiniteData<Page>>(ITEMS_QUERY_KEY)
        ?.pages.flatMap((p) => p.items.map((i) => i.id));

    // A refetch of every page starts, then the item is deleted mid-flight
    act(() => {
      void client.refetchQueries({ queryKey: ITEMS_QUERY_KEY });
    });
    act(() => result.current("b"));
    expect(listedIds()).toEqual(["a"]);

    // The refetch read the list before the delete, and still has the item
    await act(async () => respond(page("a", "b")));

    expect(listedIds()).toEqual(["a"]);
  });
});
