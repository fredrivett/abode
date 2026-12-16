"use client";

import { EyeOff } from "lucide-react";
import Link from "next/link";
import posthog from "posthog-js";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ITEM_KIND_LABELS } from "@/lib/item-kind-reassignment";
import type { HomeFeedSettings } from "@/lib/items/use-home-feed";
import { createFilterId, type SearchState } from "@/lib/search/types";

type HomeHiddenControlProps = {
  settings: HomeFeedSettings;
  onSearch: (state: SearchState) => void;
};

/**
 * Quiet eye-off + count at the right of the home search bar, shown while the
 * user's home feed hides some kinds. Its popover names them and offers to
 * search for them (search ignores the home filter) or edit the rules.
 */
export function HomeHiddenControl({
  settings,
  onSearch,
}: HomeHiddenControlProps) {
  const [open, setOpen] = useState(false);
  const { hiddenKinds, hiddenCount } = settings;
  if (hiddenKinds.length === 0) return null;

  const label = `${hiddenCount} ${hiddenCount === 1 ? "item" : "items"} hidden from home`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost-subtle"
          size="sm"
          className="h-7 shrink-0 gap-1 px-1.5 text-muted-foreground/80 text-xs tabular-nums"
          aria-label={label}
          title={label}
        >
          <EyeOff className="size-3.5" />
          {hiddenCount}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3">
        <p className="font-medium text-sm">{label}</p>
        <p className="mt-1 text-muted-foreground text-xs">
          {hiddenKinds.map((kind) => `${ITEM_KIND_LABELS[kind]}s`).join(", ")}{" "}
          stay saved and searchable, but don&apos;t show here.
        </p>
        <div className="mt-3 flex gap-2">
          <Button
            size="sm"
            onClick={() => {
              setOpen(false);
              posthog.capture("home_feed_hidden_shown", {
                hidden_kinds: hiddenKinds,
              });
              onSearch({
                query: "",
                filters: [
                  {
                    id: createFilterId(),
                    type: "type",
                    value: hiddenKinds.join("|"),
                    negated: false,
                  },
                ],
              });
            }}
          >
            Show them
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link href="/settings/home-feed">Edit</Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
