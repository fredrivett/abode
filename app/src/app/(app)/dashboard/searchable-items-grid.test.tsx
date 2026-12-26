import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Item } from "@/lib/types/item";

const mockUseSearchResults = vi.fn();

// Controllable next/navigation mock — a stable instance per value.
const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
}));

// The provider only needs to render its children in these prop-capture tests.
vi.mock("./item-dialog-context", () => ({
  ItemDialogProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/lib/search", () => ({
  useSearch: () => ({ state: { query: "", filters: [] }, clearAll: vi.fn() }),
  useSearchResults: () => mockUseSearchResults(),
}));

// Stable spies for the rename wiring, plus a capture slot for the prop the grid
// hands the (stubbed) dialog. Hoisted so the vi.mock factories can reference them.
const renameSpies = vi.hoisted(() => ({
  updateCachedTitle: vi.fn(),
  patchItemTitle: vi.fn(),
  onItemRenamed: null as ((itemId: string, title: string) => void) | null,
}));

vi.mock("@/lib/api-hooks", () => ({
  useItemsInfinite: () => ({
    data: undefined,
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    error: null,
  }),
  useUpdateCachedItemTitle: () => renameSpies.updateCachedTitle,
}));

vi.mock("@/lib/use-processing-poll", () => ({
  useProcessingPoll: vi.fn(),
}));

type CapturedProps = {
  items: Item[];
  listKey?: string;
  showComposer?: boolean;
  isSearchPending?: boolean;
  hasMore?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => void;
  total?: number;
};

let captured: CapturedProps = { items: [] };
vi.mock("./items-grid", () => ({
  ItemsGrid: (props: CapturedProps) => {
    captured = props;
    return null;
  },
}));

// The central detail dialog is exercised in its own test; stub it here so this
// list-logic test doesn't pull in the heavy item-card tree, but capture the
// rename handler the grid passes it so we can assert the wiring.
// Draft state for the composer; not what this wiring test is about
vi.mock("./note-draft-context", () => ({
  NoteDraftProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./_components/central-item-dialog", () => ({
  CentralItemDialog: ({
    onItemRenamed,
  }: {
    onItemRenamed: (itemId: string, title: string) => void;
  }) => {
    renameSpies.onItemRenamed = onItemRenamed;
    return null;
  },
}));

import { SearchableItemsGrid } from "./searchable-items-grid";

const item = (id: string): Item => ({ id }) as unknown as Item;

type SearchResults = ReturnType<typeof mockUseSearchResults>;

function makeSearchResults(overrides: Partial<SearchResults>): SearchResults {
  return {
    searchKey: "search-a",
    isLoading: false,
    isSearching: false,
    hasReceivedResults: false,
    items: [],
    total: 0,
    cursor: null,
    hasMore: false,
    error: null,
    warnings: undefined,
    loadMore: vi.fn(),
    patchItemTitle: renameSpies.patchItemTitle,
    hasActiveSearch: false,
    ...overrides,
  };
}

const FULL_LIST = [item("full-1"), item("full-2")];

function renderGrid(initialOpenItem: Item | null = null) {
  return render(
    <SearchableItemsGrid
      initialItems={FULL_LIST}
      initialCursor={null}
      initialHasMore={false}
      initialTotal={FULL_LIST.length}
      initialNoteDraft={null}
      initialOpenItem={initialOpenItem}
    />,
  );
}

function rerenderGrid(rerender: (ui: React.ReactElement) => void) {
  rerender(
    <SearchableItemsGrid
      initialItems={FULL_LIST}
      initialCursor={null}
      initialHasMore={false}
      initialTotal={FULL_LIST.length}
      initialNoteDraft={null}
      initialOpenItem={null}
    />,
  );
}

describe("SearchableItemsGrid", () => {
  beforeEach(() => {
    captured = { items: [] };
    nav.params = new URLSearchParams();
    mockUseSearchResults.mockReset();
    renameSpies.updateCachedTitle.mockClear();
    renameSpies.patchItemTitle.mockClear();
    renameSpies.onItemRenamed = null;
  });

  it("routes a dialog rename to both the item cache and the search-results state", () => {
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({ hasActiveSearch: true }),
    );
    renderGrid();

    // Fire the handler the grid handed the (stubbed) central dialog.
    renameSpies.onItemRenamed?.("item-9", "New Title");

    expect(renameSpies.updateCachedTitle).toHaveBeenCalledWith(
      "item-9",
      "New Title",
    );
    expect(renameSpies.patchItemTitle).toHaveBeenCalledWith(
      "item-9",
      "New Title",
    );
  });

  it("shows the full list and an enabled composer when there is no active search", () => {
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({ hasActiveSearch: false }),
    );
    renderGrid();
    expect(captured.items.map((i) => i.id)).toEqual(["full-1", "full-2"]);
    expect(captured.showComposer).toBe(true);
    expect(captured.isSearchPending).toBe(false);
  });

  it("shows resolved search results and hides the composer when a search completes", () => {
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        hasActiveSearch: true,
        hasReceivedResults: true,
        items: [item("match-a")],
        total: 1,
      }),
    );
    renderGrid();
    expect(captured.items.map((i) => i.id)).toEqual(["match-a"]);
    expect(captured.showComposer).toBe(false);
  });

  it("keeps the full list with a disabled composer while the first search is in flight", () => {
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        hasActiveSearch: true,
        isSearching: true,
        items: [],
      }),
    );
    renderGrid();
    // Still the full list (not flipped or emptied) so the grid doesn't reflow...
    expect(captured.items.map((i) => i.id)).toEqual(["full-1", "full-2"]);
    // ...but the composer is present and the grid is marked pending (dimmed)
    expect(captured.showComposer).toBe(true);
    expect(captured.isSearchPending).toBe(true);
  });

  it("keeps the previous results in flight instead of flipping to the full list", () => {
    // First: a completed search
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        hasActiveSearch: true,
        hasReceivedResults: true,
        items: [item("match-a")],
        total: 1,
      }),
    );
    const { rerender } = renderGrid();
    expect(captured.items.map((i) => i.id)).toEqual(["match-a"]);
    expect(captured.listKey).toBe("search-a");

    // Next keystroke: a new query is in flight (previous items still held)
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        searchKey: "search-b",
        hasActiveSearch: true,
        isSearching: true,
        items: [item("match-a")],
        total: 1,
      }),
    );
    rerenderGrid(rerender);

    // Still the previous match, composer stays hidden (we're showing results),
    // and the grid is dimmed while the new query loads
    expect(captured.items.map((i) => i.id)).toEqual(["match-a"]);
    expect(captured.showComposer).toBe(false);
    expect(captured.isSearchPending).toBe(true);
    // The grid lays out afresh when the new results land, not before
    expect(captured.listKey).toBe("search-a");

    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        searchKey: "search-b",
        hasActiveSearch: true,
        hasReceivedResults: true,
        items: [item("match-a")],
        total: 1,
      }),
    );
    rerenderGrid(rerender);
    expect(captured.listKey).toBe("search-b");
  });

  it("wires the search's own pagination when a filter is active", () => {
    // A tag filter returns page 1 (below its full total) plus a cursor: the grid
    // must paginate through the search's loadMore, not the full-list handlers,
    // and report the search total so it can keep loading past the first page.
    const searchLoadMore = vi.fn();
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        hasActiveSearch: true,
        hasReceivedResults: true,
        items: [item("match-a")],
        total: 170,
        cursor: "next-page",
        hasMore: true,
        loadMore: searchLoadMore,
      }),
    );
    renderGrid();

    expect(captured.total).toBe(170);
    expect(captured.hasMore).toBe(true);
    captured.onLoadMore?.();
    expect(searchLoadMore).toHaveBeenCalledTimes(1);
  });

  it("stops paginating the stale cursor while a refined query is pending", () => {
    // Refining an already-paginated search leaves the previous cursor exposed
    // (hasMore true) until the new results land. hasMore must be gated off while
    // pending so the infinite-scroll observer can't fire loadMore on the stale
    // cursor and supersede the first-page request.
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        hasActiveSearch: true,
        isSearching: true,
        items: [item("stale-a")],
        total: 170,
        cursor: "stale-cursor",
        hasMore: true,
      }),
    );
    renderGrid();

    expect(captured.isSearchPending).toBe(true);
    expect(captured.hasMore).toBe(false);
  });

  it("does not dim the grid while a search's next page is loading", () => {
    // Loading more search results appends rather than replacing, so the grid
    // shows skeletons (isLoadingMore) without being marked pending/dimmed.
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({
        hasActiveSearch: true,
        hasReceivedResults: true,
        isLoading: true,
        items: [item("match-a")],
        total: 170,
        cursor: "next-page",
        hasMore: true,
      }),
    );
    renderGrid();

    expect(captured.isSearchPending).toBe(false);
    expect(captured.isLoadingMore).toBe(true);
  });

  it("passes the loaded list straight through, without injecting the open item", () => {
    // An off-grid open item (deep link, or a similar-images click) is rendered
    // by the central dialog, not injected as a grid card — so the
    // grid always shows exactly the loaded list.
    nav.params = new URLSearchParams("item=deep-linked");
    mockUseSearchResults.mockReturnValue(
      makeSearchResults({ hasActiveSearch: false }),
    );
    renderGrid(item("deep-linked"));
    expect(captured.items.map((i) => i.id)).toEqual(["full-1", "full-2"]);
  });
});
