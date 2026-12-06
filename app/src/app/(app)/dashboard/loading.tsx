import { ItemCardSkeleton, SKELETON_FRAMES } from "./item-card-skeleton";

// Two passes so wide screens get more than one row; the second reversed so the
// columns don't mirror each other
const FRAMES = [
  ...SKELETON_FRAMES.map((frame) => ({ ...frame, key: `a-${frame.id}` })),
  ...SKELETON_FRAMES.toReversed().map((frame) => ({
    ...frame,
    key: `b-${frame.id}`,
  })),
];

/**
 * Streams in under the header while the first page of items loads, so a slow
 * network shows the grid's shape instead of a frozen screen. Columns follow the
 * user's zoom via the CSS variables `GRID_DENSITY_INIT_SCRIPT` sets on <html>
 * (multi-column fits columns the same way `masonryColumns` does), and so does
 * the radius `gridCardStyle` reads from `--grid-border-radius`
 */
export default function DashboardLoading() {
  return (
    <div
      role="status"
      className="[--grid-border-radius:var(--grid-radius)] [column-gap:var(--grid-gap)] [column-width:var(--grid-frame-width)] lg:[--grid-border-radius:var(--grid-radius-lg)] lg:[column-gap:var(--grid-gap-lg)] lg:[column-width:var(--grid-frame-width-lg)]"
    >
      <span className="sr-only">Loading your items</span>
      {FRAMES.map((frame) => (
        <div
          key={frame.key}
          className="mb-(--grid-gap) break-inside-avoid lg:mb-(--grid-gap-lg)"
          style={{ aspectRatio: `${frame.width} / ${frame.height}` }}
        >
          <ItemCardSkeleton />
        </div>
      ))}
    </div>
  );
}
