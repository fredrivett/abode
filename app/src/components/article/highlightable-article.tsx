"use client";

import type { ArticleHighlight } from "@prisma/client";
import { Highlighter, Share2, Trash2 } from "lucide-react";
import Markdown from "markdown-to-jsx";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import {
  clampRangeToContainer,
  fromRange,
  toRange,
  wrapRangeWithHighlight,
} from "@/lib/highlights/dom-anchoring";
import type { ShareableHighlight } from "@/lib/highlights/share";
import {
  useCreateHighlight,
  useDeleteHighlight,
  useItemHighlights,
} from "@/lib/highlights/use-highlights";
import { ArticleTable } from "./article-table";
import { INK_MARK_CLASS, useHighlightInk } from "./highlight-ink";
import { TweetEmbed } from "./tweet-embed";

type HighlightData = Pick<
  ArticleHighlight,
  "id" | "startOffset" | "endOffset" | "text" | "note"
>;

type Props = {
  itemId: string;
  content: string;
  className?: string;
  onHighlightClick?: (highlight: HighlightData) => void;
  scrollToHighlightId?: string | null;
  /** Adds a Share action to a clicked highlight's menu */
  onShareHighlight?: (highlight: ShareableHighlight) => void;
};

type SelectionState = {
  text: string;
  startOffset: number;
  endOffset: number;
  anchorRect: DOMRect;
  /**
   * Touch selections get the native callout (Copy, Look Up…), which iOS flips
   * above or below the selection and web pages can't move, so their Highlight
   * action sits in a bar pinned to the bottom of the screen instead
   */
  placement: "popover" | "bar";
} | null;

type ClickedHighlightState = {
  id: string;
  anchorRect: DOMRect;
  confirmDelete: boolean;
} | null;

const HIGHLIGHT_CLASS = `${INK_MARK_CLASS} cursor-pointer`;

const TWEET_MARKER_REGEX = /^\[\[TWEET:(\d+)\]\]$/;

// Touch selections (long-press, then dragging the handles) emit a stream of
// `selectionchange` events and no mouseup, so wait for the selection to settle
const SELECTION_SETTLE_MS = 250;

/**
 * Custom paragraph component that renders tweet embeds when the content
 * matches the [[TWEET:id]] marker pattern.
 */
function TweetParagraph({ children }: { children?: ReactNode }) {
  // Check if this paragraph contains only a tweet marker
  if (typeof children === "string") {
    const match = children.match(TWEET_MARKER_REGEX);
    if (match) {
      return <TweetEmbed tweetId={match[1]} />;
    }
  }

  // Handle case where children is an array with a single string element
  if (
    Array.isArray(children) &&
    children.length === 1 &&
    typeof children[0] === "string"
  ) {
    const match = children[0].match(TWEET_MARKER_REGEX);
    if (match) {
      return <TweetEmbed tweetId={match[1]} />;
    }
  }

  return <p>{children}</p>;
}

/**
 * Article content with highlighting capabilities.
 * Renders markdown, then applies highlights to the DOM post-render.
 */
export function HighlightableArticle({
  itemId,
  content,
  className,
  onHighlightClick,
  scrollToHighlightId,
  onShareHighlight,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<SelectionState>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(
    null,
  );
  const [clickedHighlight, setClickedHighlight] =
    useState<ClickedHighlightState>(null);
  const pointerTypeRef = useRef("mouse");
  // A mouse drag-select reports once on release rather than on every change
  const mouseSelectingRef = useRef(false);
  // Tapping the popover or bar can collapse the selection (iOS) before the tap lands
  const pressingPopoverRef = useRef(false);

  const { data: highlights = [] } = useItemHighlights(itemId);
  const createHighlight = useCreateHighlight(itemId);
  const deleteHighlight = useDeleteHighlight(itemId);

  // Apply highlights to the DOM after markdown renders
  useEffect(() => {
    const container = contentRef.current;
    if (!container) return;

    // Remove existing highlights first
    const existingMarks = container.querySelectorAll("mark[data-highlight-id]");
    const parentsToNormalize = new Set<Node>();
    for (const mark of existingMarks) {
      const parent = mark.parentNode;
      if (parent) {
        const text = document.createTextNode(mark.textContent ?? "");
        parent.replaceChild(text, mark);
        parentsToNormalize.add(parent);
      }
    }
    // Normalize after all marks are removed to merge adjacent text nodes
    for (const parent of parentsToNormalize) {
      (parent as Element).normalize();
    }

    // Apply each highlight
    for (const highlight of highlights) {
      const range = toRange(
        container,
        highlight.startOffset,
        highlight.endOffset,
      );
      if (range) {
        wrapRangeWithHighlight(range, highlight.id, HIGHLIGHT_CLASS);
      }
    }
  }, [highlights]);

  // After the effect above: measures the marks it wraps
  const { inkLayer, drawHighlight } = useHighlightInk({
    containerRef: contentRef,
    highlights,
    activeId: activeHighlightId,
  });

  // Scroll to a highlight and redraw its ink when scrollToHighlightId changes
  useEffect(() => {
    if (!scrollToHighlightId) return;
    const container = contentRef.current;
    if (!container) return;

    const firstMark = container.querySelector(
      `mark[data-highlight-id="${scrollToHighlightId}"]`,
    );
    if (!firstMark) return;

    firstMark.scrollIntoView({ behavior: "smooth", block: "center" });
    drawHighlight(scrollToHighlightId);
  }, [scrollToHighlightId, drawHighlight]);

  const syncSelection = useCallback(() => {
    const container = contentRef.current;
    if (!container) return;

    const sel = window.getSelection();
    // Keep only the part inside the article, so a drag released outside it still counts
    const range =
      sel && !sel.isCollapsed && sel.rangeCount > 0
        ? clampRangeToContainer(container, sel.getRangeAt(0))
        : null;
    const selectedText = range?.toString().trim() ?? "";

    if (!range || selectedText.length < 3) {
      if (!pressingPopoverRef.current) setSelection(null);
      return;
    }

    // Calculate offsets from the rendered DOM
    const position = fromRange(container, range);
    pressingPopoverRef.current = false;
    setSelection({
      text: selectedText,
      startOffset: position.start,
      endOffset: position.end,
      anchorRect: range.getBoundingClientRect(),
      placement: pointerTypeRef.current === "mouse" ? "popover" : "bar",
    });
  }, []);

  useEffect(() => {
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const handleSelectionChange = () => {
      if (mouseSelectingRef.current) return;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(syncSelection, SELECTION_SETTLE_MS);
    };

    const handlePointerUp = () => {
      if (!mouseSelectingRef.current) return;
      mouseSelectingRef.current = false;
      // Defer a tick: a click inside an existing selection only collapses it after release
      clearTimeout(settleTimer);
      settleTimer = setTimeout(syncSelection, 0);
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("pointerup", handlePointerUp);
    return () => {
      clearTimeout(settleTimer);
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("pointerup", handlePointerUp);
    };
  }, [syncSelection]);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    pointerTypeRef.current = e.pointerType;
    mouseSelectingRef.current = e.pointerType === "mouse";
  }, []);

  const handleMouseOver = useCallback((e: React.MouseEvent) => {
    const mark = (e.target as Element).closest("mark[data-highlight-id]");
    if (mark) {
      setActiveHighlightId((mark as HTMLElement).dataset.highlightId ?? null);
    }
  }, []);

  const handleMouseOut = useCallback((e: React.MouseEvent) => {
    const mark = (e.target as Element).closest("mark[data-highlight-id]");
    if (mark) {
      setActiveHighlightId(null);
    }
  }, []);

  const handleFocus = useCallback((e: React.FocusEvent) => {
    const mark = (e.target as Element).closest("mark[data-highlight-id]");
    if (mark) {
      setActiveHighlightId((mark as HTMLElement).dataset.highlightId ?? null);
    }
  }, []);

  const handleBlur = useCallback((e: React.FocusEvent) => {
    const mark = (e.target as Element).closest("mark[data-highlight-id]");
    if (mark) {
      setActiveHighlightId(null);
    }
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;

      const mark = (e.target as Element).closest("mark[data-highlight-id]");
      if (mark && onHighlightClick) {
        const highlightId = (mark as HTMLElement).dataset.highlightId;
        const highlight = highlights.find((h) => h.id === highlightId);
        if (highlight) {
          e.preventDefault();
          e.stopPropagation();
          onHighlightClick(highlight);
        }
      }
    },
    [highlights, onHighlightClick],
  );

  const handleClick = useCallback((e: React.MouseEvent) => {
    // Don't show delete popover if user has selected text (they might want to create a new highlight)
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) {
      return;
    }

    const mark = (e.target as Element).closest("mark[data-highlight-id]");
    if (mark) {
      const highlightId = (mark as HTMLElement).dataset.highlightId;
      if (highlightId) {
        e.stopPropagation();
        const rect = mark.getBoundingClientRect();
        // Always set fresh state to ensure position updates even if clicking a different highlight
        setClickedHighlight((prev) => {
          // If clicking the same highlight, just toggle it off
          if (prev?.id === highlightId) {
            return null;
          }
          return {
            id: highlightId,
            anchorRect: rect,
            confirmDelete: false,
          };
        });
      }
    }
  }, []);

  const handleCreateHighlight = useCallback(async () => {
    if (!selection) return;

    try {
      const created = await createHighlight.mutateAsync({
        startOffset: selection.startOffset,
        endOffset: selection.endOffset,
        text: selection.text,
      });
      // Its ink sweeps in once the refetched highlight is wrapped
      drawHighlight(created.id);

      // Clear selection
      window.getSelection()?.removeAllRanges();
      setSelection(null);

      toast.success("Highlight created");
    } catch {
      toast.error("Failed to create highlight");
    } finally {
      pressingPopoverRef.current = false;
    }
  }, [selection, createHighlight, drawHighlight]);

  // Leaves the text selected: an outside press may be the user adjusting the
  // selection handles, and a new selection reopens the popover
  const handleClosePopover = useCallback(() => {
    pressingPopoverRef.current = false;
    setSelection(null);
  }, []);

  const handlePressSelectionAction = useCallback(() => {
    pressingPopoverRef.current = true;
  }, []);

  const handleCancelSelectionAction = useCallback(() => {
    pressingPopoverRef.current = false;
  }, []);

  const handleCloseHighlightPopover = useCallback(() => {
    setClickedHighlight(null);
  }, []);

  const handleDeleteClick = useCallback(() => {
    setClickedHighlight((prev) =>
      prev ? { ...prev, confirmDelete: true } : null,
    );
  }, []);

  const handleShareClick = useCallback(() => {
    const highlight = highlights.find((h) => h.id === clickedHighlight?.id);
    if (!highlight || !onShareHighlight) return;
    setClickedHighlight(null);
    onShareHighlight({ id: highlight.id, text: highlight.text });
  }, [clickedHighlight, highlights, onShareHighlight]);

  const handleConfirmDelete = useCallback(async () => {
    if (!clickedHighlight) return;

    try {
      await deleteHighlight.mutateAsync(clickedHighlight.id);
      setClickedHighlight(null);
      toast.success("Highlight deleted");
    } catch {
      toast.error("Failed to delete highlight");
    }
  }, [clickedHighlight, deleteHighlight]);

  const highlightButton = (
    <Button
      variant="ghost"
      size="sm"
      className="gap-2"
      onClick={handleCreateHighlight}
      disabled={createHighlight.isPending}
    >
      <Highlighter className="size-4" />
      Highlight
    </Button>
  );

  return (
    <div ref={containerRef}>
      {/* isolate: the ink layer paints behind the text but above the page */}
      <div className="relative isolate">
        {/* select-text: the item dialog's swipe-to-dismiss drag disables text
            selection (and the iOS callout) on touch devices */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Event delegation for highlights */}
        <div
          ref={contentRef}
          className="select-text [-webkit-touch-callout:default]"
          onPointerDown={handlePointerDown}
          onMouseOver={handleMouseOver}
          onMouseOut={handleMouseOut}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onClick={handleClick}
          onKeyDown={handleKeyDown}
        >
          <Markdown
            className={className}
            options={{
              overrides: {
                p: TweetParagraph,
                table: ArticleTable,
              },
            }}
          >
            {content}
          </Markdown>
        </div>
        {inkLayer}
      </div>

      <Popover
        open={selection?.placement === "popover"}
        onOpenChange={(open) => !open && handleClosePopover()}
      >
        <PopoverAnchor
          style={{
            position: "fixed",
            left: selection
              ? selection.anchorRect.left + selection.anchorRect.width / 2
              : 0,
            top: selection ? selection.anchorRect.top - 8 : 0,
            width: 0,
            height: 0,
          }}
        />
        <PopoverContent
          side="top"
          sideOffset={8}
          className="w-auto p-1"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={() => window.getSelection()?.removeAllRanges()}
          onPointerDown={handlePressSelectionAction}
          onPointerCancel={handleCancelSelectionAction}
        >
          {highlightButton}
        </PopoverContent>
      </Popover>

      {selection?.placement === "bar" && (
        <div
          data-testid="highlight-selection-bar"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <div
            className="fade-in-0 slide-in-from-bottom-2 pointer-events-auto animate-in rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"
            onPointerDown={handlePressSelectionAction}
            onPointerCancel={handleCancelSelectionAction}
          >
            {highlightButton}
          </div>
        </div>
      )}

      {/* Clicked highlight actions (share / delete) */}
      <Popover
        key={clickedHighlight?.id}
        open={!!clickedHighlight}
        onOpenChange={(open) => !open && handleCloseHighlightPopover()}
      >
        <PopoverAnchor
          style={{
            position: "fixed",
            left: clickedHighlight
              ? clickedHighlight.anchorRect.left +
                clickedHighlight.anchorRect.width / 2
              : 0,
            top: clickedHighlight ? clickedHighlight.anchorRect.top - 8 : 0,
            width: 0,
            height: 0,
          }}
        />
        <PopoverContent
          side="top"
          sideOffset={8}
          className="w-auto p-1"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          {clickedHighlight?.confirmDelete ? (
            <Button
              variant="ghost"
              size="sm"
              className="gap-2 text-destructive hover:text-destructive"
              onClick={handleConfirmDelete}
              disabled={deleteHighlight.isPending}
            >
              <Trash2 className="size-4" />
              Confirm delete?
            </Button>
          ) : (
            <div className="flex items-center gap-0.5">
              {onShareHighlight && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-2"
                  onClick={handleShareClick}
                >
                  <Share2 className="size-4" />
                  Share
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="gap-2"
                onClick={handleDeleteClick}
              >
                <Trash2 className="size-4" />
                Delete
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
