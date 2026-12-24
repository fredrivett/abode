"use client";

import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  groupInkLines,
  type InkRect,
  inkPath,
  inkSeed,
} from "@/lib/highlights/ink";

/** Class for highlight marks: the ink layer paints them, so they stay transparent */
export const INK_MARK_CLASS = "bg-transparent text-inherit";

// Room around each line for the stroke's spill and tilt, in px
const PAD = 4;
// Drawing speed, and how long a short or long line may take, in ms
const MS_PER_PX = 1.1;
const MIN_LINE_MS = 140;
const MAX_LINE_MS = 520;
// Wet ink holds briefly after the last line, then dries lighter
const DRY_DELAY_MS = 250;

type InkLine = InkRect & { drawDelay: number; drawDuration: number };

function measure(container: HTMLElement): Map<string, InkLine[]> {
  const origin = container.getBoundingClientRect();
  const rectsById = new Map<string, InkRect[]>();
  for (const mark of container.querySelectorAll<HTMLElement>(
    "mark[data-highlight-id]",
  )) {
    const id = mark.dataset.highlightId;
    if (!id) continue;
    const rects = rectsById.get(id) ?? [];
    // The ink layer sits outside any scroll area, so cut strokes off at its edges
    const area = mark.closest("[data-scroll-area]")?.getBoundingClientRect();
    for (const r of mark.getClientRects()) {
      const left = Math.max(r.left, area?.left ?? r.left);
      const right = Math.min(r.right, area?.right ?? r.right);
      if (right <= left) continue;
      rects.push({
        left: left - origin.left,
        top: r.top - origin.top,
        width: right - left,
        height: r.height,
      });
    }
    rectsById.set(id, rects);
  }

  const result = new Map<string, InkLine[]>();
  for (const [id, rects] of rectsById) {
    let elapsed = 0;
    result.set(
      id,
      groupInkLines(rects).map((line) => {
        const drawDuration = Math.min(
          MAX_LINE_MS,
          Math.max(MIN_LINE_MS, line.width * MS_PER_PX),
        );
        const drawn = { ...line, drawDelay: elapsed, drawDuration };
        elapsed += drawDuration;
        return drawn;
      }),
    );
  }
  return result;
}

/**
 * Paints each highlight in a container as hand-drawn marker ink behind the
 * text: one rough stroke per line, its shape seeded by the highlight id so no
 * two look alike, and overlapping where a passage wraps so the ink reads
 * darker there. `drawHighlight` sweeps a highlight's ink in line by line,
 * wet, and lets it dry lighter.
 *
 * Call it after the effect that wraps highlights in `<mark>`s: it measures
 * those marks when `highlights` changes, and again when the container resizes or
 * a `data-scroll-area` inside it scrolls.
 * Render `inkLayer` as a sibling of the container inside a `relative isolate`
 * wrapper with no padding.
 */
export function useHighlightInk({
  containerRef,
  highlights,
  activeId = null,
}: {
  containerRef: RefObject<HTMLElement | null>;
  highlights: readonly unknown[];
  activeId?: string | null;
}) {
  const [lines, setLines] = useState<Map<string, InkLine[]>>(() => new Map());
  const measuredRef = useRef("");
  // Each draw request bumps a counter that remounts the strokes, replaying the sweep
  const [draws, setDraws] = useState<Record<string, number>>({});
  // Ids whose ink is still wet; dried ink must not replay when a line remounts
  const [wet, setWet] = useState<ReadonlySet<string>>(() => new Set());

  // The owner view's loading fallback is a fresh `[]` every render; key on content
  // so only a real change re-measures and re-creates the observer
  const highlightsKey = JSON.stringify(highlights);

  // biome-ignore lint/correctness/useExhaustiveDependencies: highlightsKey changing means the marks were re-applied
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Skip unchanged layouts, e.g. a resize that didn't rewrap any line
    const update = () => {
      const next = measure(container);
      const key = JSON.stringify(Array.from(next));
      if (key === measuredRef.current) return;
      measuredRef.current = key;
      setLines(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    // Scroll events don't bubble, so catch a wide table's on the way down
    container.addEventListener("scroll", update, {
      capture: true,
      passive: true,
    });
    void document.fonts?.ready.then(update);
    return () => {
      observer.disconnect();
      container.removeEventListener("scroll", update, { capture: true });
    };
  }, [containerRef, highlightsKey]);

  const drawHighlight = useCallback((id: string) => {
    setDraws((prev) => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }));
    setWet((prev) => new Set(prev).add(id));
  }, []);

  const handleDried = useCallback((id: string) => {
    setWet((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const inkLayer = (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
      {Array.from(lines, ([id, idLines]) => {
        const sweep = idLines.reduce((ms, line) => ms + line.drawDuration, 0);
        return idLines.map((line, i) => (
          <svg
            // A line is the highlight's i-th stroke: resizing reshapes it in place
            // biome-ignore lint/suspicious/noArrayIndexKey: strokes have no identity beyond their order
            key={`${id}:${draws[id] ?? 0}:${i}`}
            aria-hidden="true"
            data-ink-id={id}
            data-active={id === activeId ? "" : undefined}
            className={
              wet.has(id) ? "highlight-ink highlight-ink-wet" : "highlight-ink"
            }
            onAnimationEnd={
              i === idLines.length - 1
                ? (e) => {
                    if (e.animationName === "highlight-ink-dry")
                      handleDried(id);
                  }
                : undefined
            }
            style={
              {
                left: line.left - PAD,
                top: line.top - PAD,
                "--ink-draw-delay": `${line.drawDelay}ms`,
                "--ink-draw-duration": `${line.drawDuration}ms`,
                "--ink-dry-delay": `${sweep + DRY_DELAY_MS}ms`,
              } as CSSProperties
            }
            width={line.width + PAD * 2}
            height={line.height + PAD * 2}
            viewBox={`${-PAD} ${-PAD} ${line.width + PAD * 2} ${line.height + PAD * 2}`}
          >
            <path
              d={inkPath({
                width: line.width,
                height: line.height,
                seed: inkSeed(`${id}:${i}`),
              })}
            />
          </svg>
        ));
      })}
    </div>
  );

  return { inkLayer, drawHighlight };
}
