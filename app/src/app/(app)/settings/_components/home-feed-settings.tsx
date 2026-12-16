"use client";

import type { ItemKind } from "@prisma/client";
import { EyeOff, Plus } from "lucide-react";
import { FilterChip } from "@/components/search/filter-chip";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IsLoading } from "@/components/ui/is-loading";
import { ITEM_KIND_LABELS } from "@/lib/item-kind-reassignment";
import { useHomeFeed } from "@/lib/items/use-home-feed";

const isItemKind = (key: string): key is ItemKind => key in ITEM_KIND_LABELS;
const ALL_KINDS = Object.keys(ITEM_KIND_LABELS).filter(isItemKind);

/** Settings → Home feed: the item kinds left off the home grid */
export function HomeFeedSettings() {
  const { settings, loadFailed, retry, setHiddenKinds, isSaving } =
    useHomeFeed();
  const hiddenKinds = settings?.hiddenKinds ?? [];
  const addable = ALL_KINDS.filter((kind) => !hiddenKinds.includes(kind));

  return (
    <section className="rounded-xl border p-6">
      <h3 className="flex items-center gap-2 font-semibold text-xl">
        <EyeOff className="size-5 text-muted-foreground" />
        Home feed
      </h3>
      <p className="mt-1 text-muted-foreground text-sm">
        Hide item types you want to keep but not see, like scanned documents.
        They stay saved and searchable, and rooms still show them.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {loadFailed && !settings ? (
          <p className="text-muted-foreground text-sm">
            Couldn&apos;t load your home feed.{" "}
            <Button
              variant="link"
              className="h-auto p-0"
              onClick={() => retry()}
            >
              Try again
            </Button>
          </p>
        ) : !settings ? (
          <IsLoading label="Loading" />
        ) : hiddenKinds.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nothing is hidden. Home shows every item.
          </p>
        ) : (
          hiddenKinds.map((kind) => (
            <FilterChip
              key={kind}
              filter={{
                id: kind,
                type: "type",
                value: ITEM_KIND_LABELS[kind],
                negated: false,
              }}
              onRemove={
                isSaving
                  ? undefined
                  : () =>
                      setHiddenKinds({
                        hiddenKinds: hiddenKinds.filter((k) => k !== kind),
                        source: "settings",
                      })
              }
            />
          ))
        )}
      </div>

      {settings && settings.hiddenCount > 0 && (
        <p className="mt-2 text-muted-foreground text-xs tabular-nums">
          {settings.hiddenCount} {settings.hiddenCount === 1 ? "item" : "items"}{" "}
          hidden from home
        </p>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            disabled={!settings || isSaving || addable.length === 0}
          >
            <Plus />
            Hide a type
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {addable.map((kind) => (
            <DropdownMenuItem
              key={kind}
              onSelect={() =>
                setHiddenKinds({
                  hiddenKinds: [...hiddenKinds, kind],
                  source: "settings",
                })
              }
            >
              {ITEM_KIND_LABELS[kind]}s
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </section>
  );
}
