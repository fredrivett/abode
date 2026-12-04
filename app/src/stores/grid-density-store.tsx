"use client";

import { ZoomIn } from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Button } from "@/components/ui/button";
import {
  applyGridDensityVars,
  DEFAULT_DENSITY,
  DENSITY_LABELS,
  DENSITY_LEVELS,
  type DensityLevel,
  GRID_DENSITY_STORAGE_KEY,
} from "@/lib/grid-density";
import { useCommandPaletteStore } from "./command-palette-store";

type GridDensityState = {
  density: DensityLevel;
  hasHydrated: boolean;
  setDensity: (density: DensityLevel) => void;
  setHasHydrated: (hydrated: boolean) => void;
};

/**
 * Manages the user's preferred grid density level, persisted to localStorage.
 *
 * Shows a toast notification with the new zoom level whenever the density changes.
 */
export const useGridDensityStore = create<GridDensityState>()(
  persist(
    (set) => ({
      density: DEFAULT_DENSITY,
      hasHydrated: false,
      setDensity: (density) => {
        set({ density });
        applyGridDensityVars(density);
        toast.custom(
          () => (
            <div className="flex w-full items-center justify-between gap-12 rounded-lg border bg-background p-4 shadow-lg">
              <span className="flex items-center gap-2 font-medium text-sm">
                <ZoomIn className="size-4" />
                Zoom: {DENSITY_LABELS[density]}
              </span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  toast.dismiss("zoom-level");
                  useCommandPaletteStore.getState().openToPage("zoom");
                }}
              >
                View options
              </Button>
            </div>
          ),
          {
            id: "zoom-level",
            duration: 3000,
          },
        );
      },
      setHasHydrated: (hydrated) => set({ hasHydrated: hydrated }),
    }),
    {
      name: GRID_DENSITY_STORAGE_KEY,
      partialize: (state) => ({ density: state.density }),
      onRehydrateStorage: () => (state) => {
        state?.setHasHydrated(true);
      },
    },
  ),
);

/** Returns the numeric index of a density level within `DENSITY_LEVELS`. */
export function getDensityIndex(density: DensityLevel): number {
  return DENSITY_LEVELS.indexOf(density);
}

/** Returns the density level at the given index, clamped to valid bounds. */
export function getDensityByIndex(index: number): DensityLevel {
  const clamped = Math.max(0, Math.min(index, DENSITY_LEVELS.length - 1));
  return DENSITY_LEVELS[clamped];
}
