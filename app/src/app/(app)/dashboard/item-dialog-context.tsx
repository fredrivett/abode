"use client";

import type { ItemKind } from "@prisma/client";
import { useSearchParams } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { debugTrace } from "@/lib/debug/trace";
import {
  isNewNoteParam,
  isPushedItemEntry,
  pushedItemEntryState,
  pushOpenItem,
  readItemParam,
  withOpenItem,
  withoutOpenItem,
} from "@/lib/items/item-dialog-url";
import { useOpenItemTabTitle } from "./use-open-item-tab-title";

/**
 * Just-enough item data to paint the detail dialog immediately while the full
 * item loads — carried from the click that opened an item outside the loaded
 * grid (e.g. a "similar images" thumbnail), so the dialog shows the title (and,
 * for image-like kinds, the cover) straight away instead of a blank shell.
 */
export type OpenItemSeed = {
  id: string;
  imageFileKey: string | null;
  title: string | null;
  /**
   * Target kind, so the loading body only shows the seed cover full-width when
   * it *is* the final view (image/webpage). For other kinds the cover is just a
   * thumbnail of something that renders differently (e.g. a tweet), so painting
   * it full-width then swapping to the real view is jarring — show a neutral
   * loading pane instead.
   */
  kind: ItemKind | null;
  blurDataUrl: string | null;
};

/** Cap on retained off-grid seeds; realistic back-navigation stays well under this. */
const MAX_SEEDS = 50;

type ItemDialogContextValue = {
  /** The item whose detail dialog the URL currently addresses, or null. */
  openItemId: string | null;
  /** Seed data for the open item when it was opened from outside the grid. */
  openItemSeed: OpenItemSeed | null;
  /** Whether the dialog is open on the note composer's draft (`?item=new`). */
  composingNote: boolean;
  /** Open an item's dialog, pushing a history entry (Back closes it). */
  openItem: (itemId: string, seed?: OpenItemSeed) => void;
  /**
   * Point the open dialog at another item without a new history entry, so
   * Back still closes it — the draft becoming the note it was saved as.
   */
  replaceOpenItem: (itemId: string) => void;
  /** Close the open dialog: pop history if we pushed, else strip the param. */
  closeItem: () => void;
  /**
   * Report the open item's live display name so the provider owns the tab
   * title. The open dialog reports it (fresh for any list it came from, and
   * updated on rename), tagged with the item id; the provider only applies a
   * report whose id matches the current open item, so a stale report can't win
   * and a transient dialog remount can't blank the title.
   */
  reportItemTitle: (report: { id: string; title: string }) => void;
};

const ItemDialogContext = createContext<ItemDialogContextValue | null>(null);

/**
 * Makes the open item-detail dialog URL-addressable (`?item=<id>`).
 *
 * A single subscriber to the search params lives here so the (potentially
 * hundreds of) grid cards don't each subscribe — they read the open item from
 * context and only re-render when it actually changes, not on every keystroke
 * the search writer pushes to the URL.
 *
 * Opening pushes a history entry so opening an item feels like navigating into
 * a sub-page: the Back button (and Esc/close, which pops that entry) returns to
 * the grid. A dialog present in the URL on load (refresh / deep link) has no
 * entry to pop, so closing strips the param in place instead of navigating away.
 */
export function ItemDialogProvider({ children }: { children: ReactNode }) {
  const searchParams = useSearchParams();
  const openItemId = readItemParam(searchParams);
  const composingNote = isNewNoteParam(searchParams);

  // Seed data (image/title) for items opened from outside the grid, so the
  // dialog can paint before the full item loads. Kept per id rather than as a
  // single value so navigating Back to a previously-seeded off-grid item still
  // has its seed to show while that item re-resolves. Bounded LRU (insertion
  // order = recency) so a long session opening many items can't grow it without
  // limit while still covering realistic back-navigation depth.
  const seedsRef = useRef<Map<string, OpenItemSeed>>(new Map());
  const openItemSeed = openItemId
    ? (seedsRef.current.get(openItemId) ?? null)
    : null;

  const openItem = useCallback((itemId: string, seed?: OpenItemSeed) => {
    if (seed !== undefined) {
      const seeds = seedsRef.current;
      // Re-insert so the id moves to newest, then evict oldest past the cap.
      seeds.delete(itemId);
      seeds.set(itemId, seed);
      while (seeds.size > MAX_SEEDS) {
        seeds.delete(seeds.keys().next().value ?? "");
      }
    }
    debugTrace("dialog", "openItem", { itemId, seeded: seed !== undefined });
    pushOpenItem(itemId);
  }, []);

  const replaceOpenItem = useCallback((itemId: string) => {
    debugTrace("dialog", "replaceOpenItem", { itemId });
    const query = withOpenItem(window.location.search, itemId);
    // Keep the entry's state, so a pushed entry still closes with Back
    window.history.replaceState(pushedItemEntryState(), "", `?${query}`);
  }, []);

  // Set while a close's history.back() is in flight: the entry (and its mark)
  // only changes once the traversal lands, so a second close (double click,
  // Esc then click) would otherwise go Back again, past the dashboard
  const backPendingRef = useRef(false);
  useEffect(() => {
    const onPopState = () => {
      backPendingRef.current = false;
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const closeItem = useCallback(() => {
    if (backPendingRef.current) return;
    // Decided by the entry, not by who pushed it: the save toast's View pushes
    // one too, and Back/Forward can land on one
    const pushed = isPushedItemEntry();
    debugTrace("dialog", "closeItem", {
      itemId: readItemParam(window.location.search),
      via: pushed ? "history.back" : "strip-param",
    });
    if (pushed) {
      backPendingRef.current = true;
      window.history.back();
      return;
    }
    // Cold load / deep link: no entry to pop, so strip the param in place and
    // stay on the dashboard rather than navigating out of the app.
    const query = withoutOpenItem(window.location.search);
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname,
    );
  }, []);

  // The tab title for the open item is owned by a dedicated hook — the dialog
  // reports its live name through the returned callback.
  const reportItemTitle = useOpenItemTabTitle(openItemId);

  const value = useMemo(
    () => ({
      openItemId,
      openItemSeed,
      composingNote,
      openItem,
      replaceOpenItem,
      closeItem,
      reportItemTitle,
    }),
    [
      openItemId,
      openItemSeed,
      composingNote,
      openItem,
      replaceOpenItem,
      closeItem,
      reportItemTitle,
    ],
  );

  return (
    <ItemDialogContext.Provider value={value}>
      {children}
    </ItemDialogContext.Provider>
  );
}

/**
 * Access the item-dialog URL controller. Returns null outside a provider (e.g.
 * the room views), where callers fall back to local dialog state.
 */
export function useItemDialog(): ItemDialogContextValue | null {
  return useContext(ItemDialogContext);
}

/**
 * Open/close state for a single item's detail dialog.
 *
 * On the dashboard the dialog is URL-addressable via {@link ItemDialogProvider}
 * (so refresh and the Back button work); everywhere else (e.g. room views)
 * there's no provider and it falls back to local component state.
 */
export function useItemDetailDialog(itemId: string): {
  isOpen: boolean;
  setOpen: (open: boolean) => void;
} {
  const itemDialog = useItemDialog();
  const [localOpen, setLocalOpen] = useState(false);

  const isOpen = itemDialog ? itemDialog.openItemId === itemId : localOpen;

  const setOpen = useCallback(
    (open: boolean) => {
      if (!itemDialog) {
        setLocalOpen(open);
        return;
      }
      if (open) itemDialog.openItem(itemId);
      else itemDialog.closeItem();
    },
    [itemDialog, itemId],
  );

  return { isOpen, setOpen };
}
