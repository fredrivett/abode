import type { ComponentProps } from "react";

// Tables without a <thead> keep header cells in the body, which `prose` leaves
// unpadded, so every cell is padded alike here
const CELL_CLASS =
  "[&_:is(td,th)]:px-3 [&_:is(td,th)]:py-2 [&_:is(td,th)]:align-baseline [&_:is(td,th):first-child]:pl-0 [&_:is(td,th):last-child]:pr-0 [&_:is(td,th)_p]:my-0";

/** A table in an article's body, scrolling sideways when it's too wide. */
export function ArticleTable(props: ComponentProps<"table">) {
  return (
    // Focusable so the keyboard can scroll it: not every browser does that itself
    <section
      aria-label="Table"
      data-scroll-area
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area needs keyboard focus
      tabIndex={0}
      className={`my-8 overflow-x-auto rounded-sm font-serif outline-none focus-visible:ring-2 focus-visible:ring-ring [&_table]:my-0 ${CELL_CLASS}`}
    >
      <table {...props} />
    </section>
  );
}
