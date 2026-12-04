import { beforeEach, describe, expect, it } from "vitest";
import {
  applyGridDensityVars,
  DENSITY_LEVELS,
  GRID_DENSITY_INIT_SCRIPT,
  GRID_DENSITY_STORAGE_KEY,
} from "@/lib/grid-density";

const VAR_NAMES = [
  "--grid-frame-width",
  "--grid-gap",
  "--grid-radius",
  "--grid-frame-width-lg",
  "--grid-gap-lg",
  "--grid-radius-lg",
];

function readRootVars() {
  const { style } = document.documentElement;
  return Object.fromEntries(
    VAR_NAMES.map((name) => [name, style.getPropertyValue(name)]),
  );
}

// Runs the bootstrap script the way the browser does (a bare IIFE)
function runScript() {
  new Function(GRID_DENSITY_INIT_SCRIPT)();
  return readRootVars();
}

function storeDensity(density: string) {
  localStorage.setItem(
    GRID_DENSITY_STORAGE_KEY,
    JSON.stringify({ state: { density }, version: 0 }),
  );
}

describe("GRID_DENSITY_INIT_SCRIPT", () => {
  beforeEach(() => {
    localStorage.clear();
    for (const name of VAR_NAMES) {
      document.documentElement.style.removeProperty(name);
    }
  });

  it("applies the persisted zoom level, not the default", () => {
    storeDensity("tiny");
    expect(runScript()).toEqual({
      "--grid-frame-width": "80px",
      "--grid-gap": "2px",
      "--grid-radius": "1px",
      "--grid-frame-width-lg": "125px",
      "--grid-gap-lg": "4px",
      "--grid-radius-lg": "2px",
    });
  });

  it.each([
    ["nothing is stored", null],
    [
      "the stored level is unknown",
      JSON.stringify({ state: { density: "x" } }),
    ],
    ["the stored value is not JSON", "{"],
  ])("falls back to the default (normal) when %s", (_, raw) => {
    if (raw !== null) localStorage.setItem(GRID_DENSITY_STORAGE_KEY, raw);
    expect(runScript()).toEqual({
      "--grid-frame-width": "150px",
      "--grid-gap": "10px",
      "--grid-radius": "6px",
      "--grid-frame-width-lg": "250px",
      "--grid-gap-lg": "16px",
      "--grid-radius-lg": "8px",
    });
  });

  it.each(DENSITY_LEVELS)("matches applyGridDensityVars for %s", (level) => {
    applyGridDensityVars(level);
    const expected = readRootVars();
    storeDensity(level === "normal" ? "micro" : "normal");
    runScript();
    storeDensity(level);
    expect(runScript()).toEqual(expected);
  });
});
