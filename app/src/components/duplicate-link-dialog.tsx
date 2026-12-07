"use client";

import { formatDistanceToNow } from "date-fns";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { getHostAndPath, getHostname } from "@/lib/url-utils";

/** The already-saved item a link save matched */
export type DuplicateLinkItem = {
  id: string;
  title: string | null;
  sourceUrl: string | null;
  createdAt: string;
};

export type DuplicateLinkChoice = "view" | "add" | "cancel";

/**
 * Asks what to do with a link the user already saved: open the saved item, or
 * save it again. Open while `item` is set.
 */
export function DuplicateLinkDialog({
  item,
  onChoice,
}: {
  item: DuplicateLinkItem | null;
  onChoice: (choice: DuplicateLinkChoice) => void;
}) {
  const url = item?.sourceUrl ?? null;

  return (
    <AlertDialog
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) onChoice("cancel");
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Already in your abode</AlertDialogTitle>
          <AlertDialogDescription>
            You saved this link{" "}
            {item &&
              formatDistanceToNow(new Date(item.createdAt), {
                addSuffix: true,
              })}
            .
          </AlertDialogDescription>
        </AlertDialogHeader>
        {item && (
          <div className="min-w-0 rounded-md border bg-muted/40 px-3 py-2">
            <p className="truncate font-medium text-sm">
              {item.title || (url ? getHostAndPath(url) : "Saved link")}
            </p>
            {url && (
              <p className="truncate text-muted-foreground text-xs">
                {getHostname(url)}
              </p>
            )}
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => onChoice("add")}>
            Save again
          </AlertDialogAction>
          <AlertDialogAction onClick={() => onChoice("view")}>
            View saved item
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
