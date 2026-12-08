/**
 * Geometry for the marker-ink highlight layer: which strokes a highlight's
 * marks need (one per text line) and the rough outline of each stroke.
 */

export type InkRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

// Consecutive lines whose gap is at most this share of the line's height
// are one passage, so their strokes overlap like a marker drawn back and forth
const MAX_PASSAGE_GAP_RATIO = 0.8;
// How much the strokes of neighbouring lines in a passage overlap, in px
const LINE_OVERLAP = 3;

/**
 * Merges a highlight's client rects (one per mark per line fragment) into one
 * rect per text line, in reading order. Neighbouring lines of a passage
 * grow towards each other until their strokes overlap
 */
export function groupInkLines(rects: InkRect[]): InkRect[] {
  const sorted = rects
    .filter((r) => r.width >= 1 && r.height >= 1)
    .sort((a, b) => a.top - b.top || a.left - b.left);

  const lines: InkRect[] = [];
  for (const rect of sorted) {
    const line = lines.find(
      (l) =>
        Math.abs(l.top + l.height / 2 - (rect.top + rect.height / 2)) <
        Math.min(l.height, rect.height) / 2,
    );
    if (!line) {
      lines.push({ ...rect });
      continue;
    }
    const right = Math.max(line.left + line.width, rect.left + rect.width);
    const bottom = Math.max(line.top + line.height, rect.top + rect.height);
    line.left = Math.min(line.left, rect.left);
    line.top = Math.min(line.top, rect.top);
    line.width = right - line.left;
    line.height = bottom - line.top;
  }

  lines.sort((a, b) => a.top - b.top || a.left - b.left);

  // Each side of a gap inside a passage reaches halfway across it, plus enough to overlap
  const reach = lines.map((line, i) => {
    const next = lines[i + 1];
    if (!next) return 0;
    const gap = next.top - (line.top + line.height);
    return gap > line.height * MAX_PASSAGE_GAP_RATIO
      ? 0
      : Math.max(0, gap) / 2 + LINE_OVERLAP / 2;
  });

  return lines.map((line, i) => {
    const up = i > 0 ? reach[i - 1] : 0;
    const down = reach[i];
    return { ...line, top: line.top - up, height: line.height + up + down };
  });
}

/** Stable 32-bit seed from a string (FNV-1a) */
export function inkSeed(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

// mulberry32: small, fast and good enough for wobble
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * A marker stroke covering a `width` × `height` box at the origin: wobbly top
 * and bottom edges, a slight tilt, and rounded, uneven ends that spill a
 * little past the box. The same seed always draws the same stroke
 */
export function inkPath({
  width,
  height,
  seed,
}: {
  width: number;
  height: number;
  seed: number;
}): string {
  const rand = random(seed);
  const between = (min: number, max: number) => min + rand() * (max - min);

  const tilt = between(-1.5, 1.5);
  const wobble = Math.min(1.8, height * 0.08);
  const cap = Math.min(height * 0.3, width / 3);
  // A chisel tip leaves each end slanted: one corner reaches further than the other
  const leftSlant = between(-3, 3);
  const rightSlant = between(-3, 3);
  const segments = Math.max(2, Math.round(width / 45));

  const edge = (y: number, fromLeft: boolean) => {
    const points: string[] = [];
    for (let i = 1; i < segments; i++) {
      const t = fromLeft ? i / segments : 1 - i / segments;
      const x = cap + t * (width - 2 * cap);
      points.push(
        `${round(x)} ${round(y + tilt * (t - 0.5) * 2 + between(-wobble, wobble))}`,
      );
    }
    return points;
  };

  const top = between(-0.5, 1);
  const bottom = height + between(-1, 0.5);
  const topRight = top + tilt;
  const topLeft = top - tilt;
  const bottomRight = bottom + tilt;
  const bottomLeft = bottom - tilt;

  const leftX = between(-3, -1);
  const rightX = width + between(1, 3);

  return [
    `M ${round(cap + leftSlant)} ${round(topLeft)}`,
    ...edge(top, true).map((p) => `L ${p}`),
    `L ${round(width - cap + rightSlant)} ${round(topRight)}`,
    // Right end: a lopsided, slanted cap
    `C ${round(rightX + rightSlant)} ${round(topRight + between(0, 2))} ${round(rightX - rightSlant)} ${round(bottomRight - between(0, 3))} ${round(width - cap - rightSlant)} ${round(bottomRight)}`,
    ...edge(bottom, false).map((p) => `L ${p}`),
    `L ${round(cap - leftSlant)} ${round(bottomLeft)}`,
    `C ${round(leftX - leftSlant)} ${round(bottomLeft - between(0, 3))} ${round(leftX + leftSlant)} ${round(topLeft + between(0, 2))} ${round(cap + leftSlant)} ${round(topLeft)}`,
    "Z",
  ].join(" ");
}
