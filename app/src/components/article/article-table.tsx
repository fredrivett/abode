import type { ComponentProps } from "react";

// Tables without a <thead> keep header cells in the body, which `prose` leaves
// unpadded, so every cell is padded alike here
const CELL_CLASS =
  "[&_:is(td,th)]:px-3 [&_:is(td,th)]:py-2 [&_:is(td,th)]:align-baseline [&_:is(td,th):first-child]:pl-0 [&_:is(td,th):last-child]:pr-0 [&_:is(td,th)_p]:my-0";

/** A table in an article's body, scrolling sideways when it's too wide. */
export function ArticleTable(props: ComponentProps<"table">) {
  return (
    <div
      className={`my-8 overflow-x-auto font-serif [&_table]:my-0 ${CELL_CLASS}`}
    >
      <table {...props} />
    </div>
  );
}
