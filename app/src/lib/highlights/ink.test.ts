import { describe, expect, it } from "vitest";
import { groupInkLines, inkPath, inkSeed } from "./ink";

const rect = (left: number, top: number, width: number, height = 20) => ({
  left,
  top,
  width,
  height,
});

describe("groupInkLines", () => {
  it("merges marks on one line into a single stroke, in reading order", () => {
    // A bold word splits the highlight into three marks on the first line
    const lines = groupInkLines([
      rect(0, 32, 80),
      rect(120, 0, 30),
      rect(10, 0, 50),
      rect(60, 1, 60, 18),
    ]);

    // The 12px gap to the next line: each side reaches 6px, plus 1.5px of overlap
    expect(lines[0]).toEqual({
      left: 10,
      top: 0,
      width: 140,
      height: 20 + 7.5,
    });
    expect(lines[1]).toEqual({
      left: 0,
      top: 32 - 7.5,
      width: 80,
      height: 20 + 7.5,
    });
  });

  it("overlaps the strokes of wrapped lines but not of separate paragraphs", () => {
    // Line height 32: lines 0 and 32 wrap; the paragraph at 100 is past a margin
    const lines = groupInkLines([
      rect(0, 0, 200),
      rect(0, 32, 200),
      rect(0, 100, 50),
    ]);

    // Wrapped lines meet in their 12px gap and overlap by 3px; the paragraph stays apart
    expect(lines.map((l) => [l.top, l.top + l.height])).toEqual([
      [0, 27.5],
      [24.5, 52],
      [100, 120],
    ]);
  });

  it("drops empty fragments at line ends", () => {
    expect(groupInkLines([rect(0, 0, 0), rect(5, 0, 40)])).toEqual([
      rect(5, 0, 40),
    ]);
  });
});

describe("inkPath", () => {
  it("draws the same stroke for a seed and a different one for another", () => {
    const size = { width: 180, height: 22 };
    const a = inkPath({ ...size, seed: inkSeed("highlight-a:0") });

    expect(inkPath({ ...size, seed: inkSeed("highlight-a:0") })).toBe(a);
    expect(inkPath({ ...size, seed: inkSeed("highlight-b:0") })).not.toBe(a);
  });
});
