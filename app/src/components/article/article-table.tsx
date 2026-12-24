"use client";

import { type ComponentProps, useRef } from "react";
import { useCanScrollX } from "@/hooks/use-can-scroll-x";
import { cn } from "@/lib/utils";

// Tables without a <thead> keep header cells in the body, which `prose` leaves
// unpadded, so every cell is padded alike here
const CELL_CLASS =
  "[&_:is(td,th)]:px-3 [&_:is(td,th)]:py-2 [&_:is(td,th)]:align-baseline [&_:is(td,th):first-child]:pl-0 [&_:is(td,th):last-child]:pr-0 [&_:is(td,th)_p]:my-0";

/**
 * A table in an article's body, scrolling sideways when it's too wide, with an
 * inner shadow on each side that has more to show.
 */
export function ArticleTable(props: ComponentProps<"table">) {
  const areaRef = useRef<HTMLElement>(null);
  const { canScroll, updateCanScroll } = useCanScrollX(areaRef);

  return (
    <div className="relative my-8">
      {/* Focusable so the keyboard can scroll it: not every browser does that itself */}
      <section
        ref={areaRef}
        aria-label="Table"
        data-scroll-area
        onScroll={updateCanScroll}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area needs keyboard focus
        tabIndex={0}
        className={`overflow-x-auto rounded-sm font-serif outline-none focus-visible:ring-2 focus-visible:ring-ring [&_table]:my-0 ${CELL_CLASS}`}
      >
        <table {...props} />
      </section>
      <EdgeShadow side="left" visible={canScroll.back} />
      <EdgeShadow side="right" visible={canScroll.forward} />
    </div>
  );
}

/** Drawn over the table: behind it, it would have to cover the highlight ink. */
function EdgeShadow({
  side,
  visible,
}: {
  side: "left" | "right";
  visible: boolean;
}) {
  return (
    <span
      aria-hidden
      data-edge-shadow={side}
      className={cn(
        "mask-y-from-75% pointer-events-none absolute inset-y-0 w-4 from-black/10 to-transparent transition-opacity duration-200 dark:from-white/12",
        side === "left" ? "left-0 bg-linear-to-r" : "right-0 bg-linear-to-l",
        visible ? "opacity-100" : "opacity-0",
      )}
    />
  );
}
