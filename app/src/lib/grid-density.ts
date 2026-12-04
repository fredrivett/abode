// Server-safe (no "use client"): the root layout inlines GRID_DENSITY_INIT_SCRIPT
// built from these, and the store and hooks read them on the client

export const DENSITY_LEVELS = [
  "micro",
  "tiny",
  "compact",
  "dense",
  "normal",
  "spacious",
  "large",
  "xlarge",
  "xxlarge",
] as const;

export type DensityLevel = (typeof DENSITY_LEVELS)[number];

export const DENSITY_LABELS: Record<DensityLevel, string> = {
  micro: "Micro",
  tiny: "Tiny",
  compact: "Compact",
  dense: "Dense",
  normal: "Normal",
  spacious: "Spacious",
  large: "Large",
  xlarge: "X-Large",
  xxlarge: "XX-Large",
};

export type DensityValues = {
  frameWidth: number;
  gap: number;
  borderRadius: number;
  fontScale: number;
};

export type DensityBreakpoint = "default" | "lg";

export const DENSITY_CONFIG: Record<
  DensityLevel,
  Record<DensityBreakpoint, DensityValues>
> = {
  micro: {
    default: { frameWidth: 60, gap: 1, borderRadius: 0, fontScale: 0.55 },
    lg: { frameWidth: 100, gap: 1, borderRadius: 0, fontScale: 0.65 },
  },
  tiny: {
    default: { frameWidth: 80, gap: 2, borderRadius: 1, fontScale: 0.65 },
    lg: { frameWidth: 125, gap: 4, borderRadius: 2, fontScale: 0.75 },
  },
  compact: {
    default: { frameWidth: 100, gap: 4, borderRadius: 2, fontScale: 0.75 },
    lg: { frameWidth: 160, gap: 8, borderRadius: 4, fontScale: 0.85 },
  },
  dense: {
    default: { frameWidth: 120, gap: 6, borderRadius: 4, fontScale: 0.8 },
    lg: { frameWidth: 200, gap: 12, borderRadius: 6, fontScale: 0.9 },
  },
  normal: {
    default: { frameWidth: 150, gap: 10, borderRadius: 6, fontScale: 0.9 },
    lg: { frameWidth: 250, gap: 16, borderRadius: 8, fontScale: 1 },
  },
  spacious: {
    default: { frameWidth: 180, gap: 12, borderRadius: 8, fontScale: 1 },
    lg: { frameWidth: 320, gap: 20, borderRadius: 10, fontScale: 1.2 },
  },
  large: {
    default: { frameWidth: 240, gap: 16, borderRadius: 10, fontScale: 1.1 },
    lg: { frameWidth: 400, gap: 24, borderRadius: 12, fontScale: 1.4 },
  },
  xlarge: {
    default: { frameWidth: 300, gap: 20, borderRadius: 12, fontScale: 1.3 },
    lg: { frameWidth: 500, gap: 28, borderRadius: 14, fontScale: 1.6 },
  },
  xxlarge: {
    default: { frameWidth: 350, gap: 24, borderRadius: 14, fontScale: 1.5 },
    lg: { frameWidth: 600, gap: 32, borderRadius: 16, fontScale: 1.8 },
  },
};

// Tailwind lg breakpoint
export const LG_BREAKPOINT = 1024;

export const DEFAULT_DENSITY: DensityLevel = "normal";

/** localStorage key the density store persists to (zustand `persist`) */
export const GRID_DENSITY_STORAGE_KEY = "abode:grid-density";

/**
 * CSS variables on the document root carrying the chosen density's column
 * width, gap and card radius per breakpoint, so markup rendered before the store hydrates
 * (the dashboard's server-rendered loading skeleton) lays out at the user's zoom
 */
export function gridDensityCssVars(
  density: DensityLevel,
): Record<string, string> {
  const { default: base, lg } = DENSITY_CONFIG[density];
  return {
    "--grid-frame-width": `${base.frameWidth}px`,
    "--grid-gap": `${base.gap}px`,
    "--grid-radius": `${base.borderRadius}px`,
    "--grid-frame-width-lg": `${lg.frameWidth}px`,
    "--grid-gap-lg": `${lg.gap}px`,
    "--grid-radius-lg": `${lg.borderRadius}px`,
  };
}

/** Writes {@link gridDensityCssVars} to the document root */
export function applyGridDensityVars(density: DensityLevel): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(gridDensityCssVars(density))) {
    root.style.setProperty(name, value);
  }
}

const VARS_BY_LEVEL = Object.fromEntries(
  DENSITY_LEVELS.map((level) => [level, gridDensityCssVars(level)]),
);

/**
 * Blocking `<head>` script that mirrors {@link applyGridDensityVars} for the
 * persisted density before first paint, since the server can't see
 * localStorage. Built from static constants only, so it's safe to inline
 */
export const GRID_DENSITY_INIT_SCRIPT = `(function(){try{
var v=${JSON.stringify(VARS_BY_LEVEL)};
var d=${JSON.stringify(DEFAULT_DENSITY)};
try{var s=JSON.parse(localStorage.getItem(${JSON.stringify(GRID_DENSITY_STORAGE_KEY)}));var p=s&&s.state&&s.state.density;if(typeof p==="string"&&Object.prototype.hasOwnProperty.call(v,p)){d=p;}}catch(e){}
var r=document.documentElement.style;
for(var k in v[d]){r.setProperty(k,v[d][k]);}
}catch(e){}})();`;
