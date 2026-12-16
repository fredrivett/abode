"use client";

import type { RoomVisibility } from "@prisma/client";
import {
  ArrowLeft,
  BarChart3,
  Hand,
  MoreHorizontal,
  Pencil,
  SearchX,
  Share2,
  Sparkles,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CentralItemDialog } from "@/app/(app)/dashboard/_components/central-item-dialog";
import { ItemCard } from "@/app/(app)/dashboard/item-card";
import { ItemDialogProvider } from "@/app/(app)/dashboard/item-dialog-context";
import { MasonryGrid } from "@/components/masonry/masonry-grid";
import { EmbedStatsDialog } from "@/components/rooms/embed-stats-dialog";
import { EmojiPickerPopover } from "@/components/rooms/emoji-picker-popover";
import { ShareRoomDialog } from "@/components/rooms/share-room-dialog";
import { VisibilityToggle } from "@/components/rooms/visibility-toggle";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EditableTitle } from "@/components/ui/editable-title";
import { Input } from "@/components/ui/input";
import { IsLoading } from "@/components/ui/is-loading";
import { ProfileTag } from "@/components/user/profile-tag";
import { useGridDensity } from "@/hooks/use-grid-density";
import {
  isNewer,
  useOnReplacedCachedItem,
  useUpdateCachedItemTitle,
} from "@/lib/api-hooks";
import { useCardFrame } from "@/lib/items/use-card-frame";
import type { Item } from "@/lib/types/item";
import type { Room, RoomItem } from "@/lib/types/room";

type RoomOwner = {
  username: string | null;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
};

/** A fresh first page of the room, replacing the grid (e.g. after a filter re-sync) */
export type RoomItemsPage = {
  items: RoomItem[];
  cursor: string | null;
  hasMore: boolean;
  itemCount: number;
};

type RoomDetailProps = {
  room: Room;
  initialItems: RoomItem[];
  initialCursor: string | null;
  initialHasMore: boolean;
  /** Replaces the loaded items and count each time a new page is passed */
  refreshed?: RoomItemsPage | null;
  /** Whether the current user owns this room. Defaults to true for backwards compatibility. */
  isOwner?: boolean;
  /** Room owner info for display (only shown when not owner) */
  roomOwner?: RoomOwner;
};

function formatBytes(bytes?: number | null) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(value >= 10 || exponent === 0 ? 0 : 1)} ${
    units[exponent]
  }`;
}

export function RoomDetail({
  room,
  initialItems,
  initialCursor,
  initialHasMore,
  refreshed = null,
  isOwner = true,
  roomOwner,
}: RoomDetailProps) {
  const router = useRouter();
  const {
    frameWidth,
    gap,
    borderRadius,
    fontScale,
    containerRef,
    hasHydrated,
  } = useGridDensity();
  const getCardFrame = useCardFrame(fontScale);
  // Auto-generated book shelves are "hidden" (dismissed) rather than deleted —
  // deleting one records a dismissal server-side so it isn't recreated.
  const isAutoShelf = room.autoKind != null;
  const [roomEmoji, setRoomEmoji] = useState(room.emoji);
  const [roomName, setRoomName] = useState(room.name);
  const [roomVisibility, setRoomVisibility] = useState(room.visibility);
  const [items, setItems] = useState(initialItems);
  // Track the room's total count locally so the header stays in sync with
  // client-side deletes. Seeded from the server count (which can exceed the
  // number of loaded items when the grid is paginated).
  const [itemCount, setItemCount] = useState(room.itemCount);
  const [cursor, setCursor] = useState<string | null>(initialCursor);
  const [hasMore, setHasMore] = useState(initialHasMore);
  // Apply a refreshed page during render rather than remounting, which would
  // also discard local edits (name, emoji, visibility) made since page load
  const [appliedRefresh, setAppliedRefresh] = useState(refreshed);
  if (refreshed !== appliedRefresh) {
    setAppliedRefresh(refreshed);
    if (refreshed) {
      setItems(refreshed.items);
      setCursor(refreshed.cursor);
      setHasMore(refreshed.hasMore);
      setItemCount(refreshed.itemCount);
    }
  }
  // Bumped per refreshed page, so a Load more started before it can't append
  // the old listing's next page (and cursor) onto the new first page
  const refreshGeneration = useRef(0);
  useEffect(() => {
    if (refreshed) refreshGeneration.current += 1;
  }, [refreshed]);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSavingName, setIsSavingName] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [showEmbedStatsDialog, setShowEmbedStatsDialog] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  // Edit dialog state
  const [editEmoji, setEditEmoji] = useState(room.emoji);
  const [editName, setEditName] = useState(room.name);
  const [editVisibility, setEditVisibility] = useState(room.visibility);

  const loadMoreItems = async () => {
    if (!hasMore || isLoadingMore || !cursor) return;

    setIsLoadingMore(true);
    const generation = refreshGeneration.current;
    try {
      const response = await fetch(
        `/api/v1/rooms/${room.id}/items?cursor=${cursor}`,
      );
      if (response.ok) {
        const data = await response.json();
        if (generation !== refreshGeneration.current) return;
        setItems((prev) => [...prev, ...data.items]);
        setCursor(data.nextCursor);
        setHasMore(data.hasMore);
      }
    } catch {
      toast.error("Failed to load more items");
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleNameSubmit = async (nextName: string) => {
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === roomName) return;
    setIsSavingName(true);
    try {
      const response = await fetch(`/api/v1/rooms/${room.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (response.ok) {
        setRoomName(trimmed);
        toast.success("Room name updated");
      } else {
        toast.error("Failed to update room name");
      }
    } catch {
      toast.error("Failed to update room name");
    } finally {
      setIsSavingName(false);
    }
  };

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      const response = await fetch(`/api/v1/rooms/${room.id}`, {
        method: "DELETE",
      });
      if (response.ok) {
        toast.success(isAutoShelf ? "Shelf hidden" : "Room deleted");
        router.push("/rooms");
      } else {
        toast.error(
          isAutoShelf ? "Failed to hide shelf" : "Failed to delete room",
        );
        setIsDeleting(false);
      }
    } catch {
      toast.error(
        isAutoShelf ? "Failed to hide shelf" : "Failed to delete room",
      );
      setIsDeleting(false);
    }
  };

  const handleOpenEditDialog = () => {
    setEditEmoji(roomEmoji);
    setEditName(roomName);
    setEditVisibility(roomVisibility);
    setShowEditDialog(true);
  };

  const handleSaveSettings = async () => {
    setIsSavingSettings(true);
    try {
      const updates: {
        name?: string;
        emoji?: string | null;
        visibility?: RoomVisibility;
      } = {};

      if (editEmoji !== roomEmoji) {
        updates.emoji = editEmoji;
      }
      if (editName.trim() !== roomName) {
        updates.name = editName.trim();
      }
      if (editVisibility !== roomVisibility) {
        updates.visibility = editVisibility;
      }

      if (Object.keys(updates).length === 0) {
        setShowEditDialog(false);
        return;
      }

      const response = await fetch(`/api/v1/rooms/${room.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });

      if (response.ok) {
        if (updates.emoji !== undefined) setRoomEmoji(updates.emoji);
        if (updates.name) setRoomName(updates.name);
        if (updates.visibility) setRoomVisibility(updates.visibility);
        toast.success("Room settings updated");
        setShowEditDialog(false);
      } else {
        toast.error("Failed to update room settings");
      }
    } catch {
      toast.error("Failed to update room settings");
    } finally {
      setIsSavingSettings(false);
    }
  };

  // The room's items live in local state (not a React Query cache), so the
  // detail dialog's rename/delete have to reach them here to keep the grid in
  // sync — no invalidation would. The owner's dialog shows the cached full
  // item, so the rename goes there too, or a reopen shows the old title.
  const updateCachedTitle = useUpdateCachedItemTitle();
  const patchRoomItemTitle = (itemId: string, title: string) => {
    setItems((prev) =>
      prev.map((i) => (i.id === itemId ? { ...i, title } : i)),
    );
    updateCachedTitle(itemId, title);
  };
  // Edits saved from the dialog (read toggle, reading status, retry) arrive as
  // the updated item; skip a copy older than the room's (an out-of-order save),
  // and keep the room's own fields (its addedAt is when the item joined the
  // room, not the library)
  useOnReplacedCachedItem(
    useCallback((updated: Item) => {
      setItems((prev) =>
        prev.map((i) =>
          i.id === updated.id && !isNewer(i, updated)
            ? { ...i, ...updated, roomItemId: i.roomItemId, addedAt: i.addedAt }
            : i,
        ),
      );
    }, []),
  );
  const removeRoomItem = (itemId: string) => {
    // The dialog can delete an item that isn't in this room (an owner deleting
    // an off-grid "similar images" result), so only touch the room when the
    // item is actually one of its loaded cards — otherwise the count would drift.
    if (!items.some((i) => i.id === itemId)) return;
    setItems((prev) => prev.filter((i) => i.id !== itemId));
    setItemCount((prev) => Math.max(0, prev - 1));
  };

  if (!hasHydrated) {
    return null;
  }

  return (
    <ItemDialogProvider>
      <div
        ref={containerRef}
        className="space-y-6"
        style={
          {
            "--grid-border-radius": `${borderRadius}px`,
            "--grid-font-scale": fontScale,
          } as CSSProperties
        }
      >
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="flex-1 space-y-2">
            {isOwner && (
              <Link
                href="/rooms"
                className="inline-flex items-center gap-1.5 text-muted-foreground text-sm hover:text-foreground"
              >
                <ArrowLeft className="size-4" />
                Back to rooms
              </Link>
            )}
            <div className="flex items-center gap-3">
              {roomEmoji && (
                <span className="text-3xl" aria-hidden>
                  {roomEmoji}
                </span>
              )}
              {isOwner ? (
                <EditableTitle
                  value={roomName}
                  onSubmit={handleNameSubmit}
                  size="2xl"
                  isSaving={isSavingName}
                />
              ) : (
                <h1 className="font-semibold font-serif text-3xl">
                  {roomName}
                </h1>
              )}
            </div>
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <span>
                {itemCount} {itemCount === 1 ? "item" : "items"}
              </span>
              {room.type === "smart" ? (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="size-3" />
                    Dynamic
                  </span>
                </>
              ) : (
                <>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Hand className="size-3" />
                    Static
                  </span>
                </>
              )}
              {roomVisibility === "public" && (
                <>
                  <span>·</span>
                  <Badge variant="secondary" className="text-xs">
                    Public
                  </Badge>
                </>
              )}
            </div>
          </div>

          {isOwner ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon">
                  <MoreHorizontal className="size-4" />
                  <span className="sr-only">Room options</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setShowShareDialog(true)}>
                  <Share2 className="size-4" />
                  Share room
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setShowEmbedStatsDialog(true)}>
                  <BarChart3 className="size-4" />
                  View embed stats
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={handleOpenEditDialog}>
                  <Pencil className="size-4" />
                  Edit room
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => setShowDeleteDialog(true)}
                >
                  <Trash2 className="size-4" />
                  {isAutoShelf ? "Hide shelf" : "Delete room"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            roomOwner && <ProfileTag user={roomOwner} />
          )}
        </div>

        {/* Items grid */}
        {items.length === 0 ? (
          <div className="flex min-h-[calc(100vh-20rem)] w-full items-center justify-center rounded-xl border border-border border-dashed bg-muted/20 px-6 py-12 text-center">
            <div className="mx-auto flex max-w-lg flex-col items-center gap-4">
              <SearchX className="size-14 text-muted-foreground" />
              <div className="space-y-2">
                <h2 className="font-semibold font-serif text-3xl">
                  No items yet
                </h2>
                <p className="text-base text-muted-foreground">
                  {room.type === "smart"
                    ? "No items currently match this room's filters. Items will appear here automatically when they match."
                    : "This room is empty. Add items to organize them here."}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
            <MasonryGrid<RoomItem>
              items={items}
              getKey={(item) => item.id}
              getFrame={getCardFrame}
              minColumnWidth={frameWidth}
              gap={gap}
              // Removing an item closes up its column instead of snapping
              animate
              renderItem={(item) => {
                const meta = item.meta || {};
                return (
                  <ItemCard
                    item={item}
                    // item.title is the single source of truth for display name
                    name={item.title ?? "Untitled"}
                    size={formatBytes(meta.size as number | undefined)}
                    mimeType={meta.type as string | undefined}
                    canEdit={isOwner}
                    onDeleted={() => removeRoomItem(item.id)}
                    room={
                      isOwner && room.type === "manual"
                        ? {
                            id: room.id,
                            name: roomName,
                            onRemoved: () => removeRoomItem(item.id),
                          }
                        : undefined
                    }
                  />
                );
              }}
            />

            {/* Load more button */}
            {hasMore && (
              <div className="flex justify-center pt-8">
                <Button
                  variant="outline"
                  onClick={loadMoreItems}
                  disabled={isLoadingMore}
                >
                  {isLoadingMore ? <IsLoading label="Loading" /> : "Load more"}
                </Button>
              </div>
            )}
          </>
        )}

        {/* Edit room dialog */}
        <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Edit room</DialogTitle>
              <DialogDescription>
                Update your room's name and visibility settings.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <label htmlFor="editRoomName" className="font-medium text-sm">
                  Room name
                </label>
                <div className="flex items-center gap-2">
                  <EmojiPickerPopover
                    value={editEmoji}
                    onChange={setEditEmoji}
                  />
                  <Input
                    id="editRoomName"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="My Collection"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <span className="font-medium text-sm">Visibility</span>
                <VisibilityToggle
                  value={editVisibility}
                  onChange={setEditVisibility}
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowEditDialog(false)}
                disabled={isSavingSettings}
              >
                Cancel
              </Button>
              <Button onClick={handleSaveSettings} disabled={isSavingSettings}>
                {isSavingSettings ? (
                  <IsLoading label="Saving" />
                ) : (
                  "Save changes"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete confirmation dialog */}
        <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {isAutoShelf ? "Hide this shelf?" : "Delete room?"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {isAutoShelf
                  ? `"${roomName}" will be hidden and won't reappear. Your books aren't affected.`
                  : `Are you sure you want to delete "${roomName}"? This will remove the room but won't delete the items in it.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDeleting}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={isDeleting}
                onClick={handleDelete}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {isDeleting ? (
                  <IsLoading label={isAutoShelf ? "Hiding" : "Deleting"} />
                ) : isAutoShelf ? (
                  "Hide shelf"
                ) : (
                  "Delete room"
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Share room dialog */}
        {roomOwner?.username && (
          <ShareRoomDialog
            open={showShareDialog}
            onOpenChange={setShowShareDialog}
            room={{
              id: room.id,
              slug: room.slug,
              name: roomName,
              emoji: roomEmoji,
              visibility: roomVisibility,
              itemCount: room.itemCount,
              filters: room.filters,
            }}
            username={roomOwner.username}
            items={items}
          />
        )}

        {/* Embed stats dialog */}
        <EmbedStatsDialog
          open={showEmbedStatsDialog}
          onOpenChange={setShowEmbedStatsDialog}
          roomId={room.id}
          roomName={roomName}
          visibility={roomVisibility}
        />

        {/* The single item-detail dialog for this room, driven by ?item=<id>.
          Cards set the open item; this resolves it from the room's items (or a
          by-id fetch for an owner's off-grid "similar images" click). */}
        <CentralItemDialog
          items={items}
          canEdit={isOwner}
          partialListItems
          onItemRenamed={patchRoomItemTitle}
          onItemDeleted={removeRoomItem}
        />
      </div>
    </ItemDialogProvider>
  );
}
