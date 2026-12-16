"use client";

import type { BookReadingStatus, ItemKind } from "@prisma/client";
import { useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Check,
  DoorOpen,
  Download,
  ExternalLink,
  Fingerprint,
  GlobeLock,
  House,
  Image as ImageIcon,
  Link2,
  Maximize2,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import posthog from "posthog-js";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { BookReadingStatusIcon } from "@/components/book/book-reading-status-icon";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IsLoading } from "@/components/ui/is-loading";
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard";
import { api } from "@/lib/api-client";
import { HOME_FEED_QUERY_KEY } from "@/lib/api-hooks";
import { ITEM_KIND_LABELS } from "@/lib/item-kind-reassignment";
import {
  BOOK_READING_STATUS_LABELS,
  BOOK_READING_STATUS_ORDER,
} from "@/lib/items/book-reading-status";
import { useArticleReading } from "@/lib/items/use-article-reading";
import { type HomeFeedSettings, useHomeFeed } from "@/lib/items/use-home-feed";
import { useItemActions } from "@/lib/items/use-item-actions";
import { useRoomMembership } from "@/lib/items/use-room-membership";
import type { Item } from "@/lib/types/item";
import { isValidUrl } from "@/lib/url-utils";
import { useUserStore } from "@/stores/user-store";

/** The manual room a card is shown in, so the menu can take the item out of it */
export type CardRoom = {
  id: string;
  name: string;
  /** Called once the item is out of the room, to drop the card */
  onRemoved: () => void;
};

type ItemCardContextMenuProps = {
  children: ReactNode;
  item: Item;
  /** The item's live display name (a rename shows before the item refetches) */
  name: string;
  /** Owner actions show only when the viewer can edit the item */
  canEdit: boolean;
  onOpen: () => void;
  onDelete: () => void;
  room?: CardRoom;
};

/**
 * Right-click menu for a grid card. It's the app's dropdown menu anchored at the
 * pointer, so it looks like every other menu in abode, and it offers the
 * one-step actions of the detail dialog: owner actions for the owner, plus an
 * Admin group for admins.
 */
export function ItemCardContextMenu({
  children,
  ...menuProps
}: ItemCardContextMenuProps) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    // React bubbles events out of portals, so ignore right-clicks in the
    // card's detail dialog, which isn't in this element's DOM
    if (!(event.target instanceof Node)) return;
    if (!event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setAnchor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
    posthog.capture("item_context_menu_opened");
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches right-clicks for the card inside, which is the interactive element
    <div className="relative h-full w-full" onContextMenu={handleContextMenu}>
      {children}
      <DropdownMenu
        open={anchor !== null}
        onOpenChange={(open) => {
          if (!open) setAnchor(null);
        }}
        // Non-modal, so right-clicking another card swaps menus in one go
        modal={false}
      >
        <DropdownMenuTrigger asChild>
          <span
            aria-hidden
            className="pointer-events-none absolute size-0"
            style={{ left: anchor?.x ?? 0, top: anchor?.y ?? 0 }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={2}
          className="min-w-52"
          // The trigger is an invisible anchor, so leave focus where it was
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {/* Mounted only while open, so idle cards carry none of its hooks */}
          <ItemMenuItems {...menuProps} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function ItemMenuItems({
  item: cardItem,
  name,
  canEdit,
  onOpen,
  onDelete,
  room,
}: Omit<ItemCardContextMenuProps, "children">) {
  const isAdmin = useUserStore((state) => state.isAdmin) ?? false;
  // Room views load items without their owner-only fields (sharing, privacy,
  // rooms, the original PDF), so fetch the whole item before showing settings
  const needsFullItem = canEdit && cardItem.sharedAt === undefined;
  const [fullItem, setFullItem] = useState<Item | null>(null);
  useEffect(() => {
    if (!needsFullItem) return;
    const controller = new AbortController();
    api
      .get<{ items: Item[] }>(`/api/v1/items?ids=${cardItem.id}`, {
        signal: controller.signal,
      })
      .then(({ items }) => setFullItem(items[0] ?? null))
      .catch(() => {
        // Settings stay hidden; the dialog still has them
      });
    return () => controller.abort();
  }, [needsFullItem, cardItem.id]);
  const item = fullItem ?? cardItem;
  const showSettings = canEdit && (!needsFullItem || fullItem !== null);
  const actions = useItemActions(item);
  const { setRead } = useArticleReading(item.id);
  const linkCopy = useCopyToClipboard({ successMessage: "Link copied" });
  const shareLinkCopy = useCopyToClipboard({
    successMessage: "Link copied — anyone with the link can view this",
    errorMessage: "Failed to copy link",
  });
  const idCopy = useCopyToClipboard({
    successMessage: "Item ID copied",
    errorMessage: "Failed to copy ID",
  });

  const isShared = item.sharedAt != null;
  const hasFile = !!(item.sourceFileKey || item.fileKey);
  const hasCover =
    (item.kind === "article" || item.kind === "webpage") && !!item.coverFileKey;
  const readAt = item.kind === "article" ? item.articleDetails?.readAt : null;
  const book = item.kind === "book" ? item.bookDetails : null;
  // Stored URLs aren't trusted as links: only http(s) gets Open original
  const sourceUrl =
    item.sourceUrl && isValidUrl(item.sourceUrl) ? item.sourceUrl : null;

  return (
    <>
      <DropdownMenuItem onSelect={onOpen}>
        <Maximize2 />
        Open
      </DropdownMenuItem>
      {sourceUrl && (
        <>
          <DropdownMenuItem asChild>
            <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink />
              Open original
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void linkCopy.copy(sourceUrl)}>
            <Link2 />
            Copy link
          </DropdownMenuItem>
        </>
      )}

      {showSettings && (
        <>
          <DropdownMenuSeparator />
          <AddToRoomSub item={item} />
          {room && <RemoveFromRoomItem itemId={item.id} room={room} />}
          {item.kind === "article" && item.articleDetails && (
            <DropdownMenuItem onSelect={() => void setRead(readAt == null)}>
              {readAt == null ? <Check /> : <RotateCcw />}
              {readAt == null ? "Mark as read" : "Mark as unread"}
            </DropdownMenuItem>
          )}
          {book && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <BookOpen />
                Reading status
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={book.status ?? ""}
                  onValueChange={(value) =>
                    void actions.setBookStatus(
                      BOOK_READING_STATUS_ORDER.find((s) => s === value) ??
                        null,
                    )
                  }
                >
                  {BOOK_READING_STATUS_ORDER.map(
                    (status: BookReadingStatus) => (
                      <DropdownMenuRadioItem key={status} value={status}>
                        <BookReadingStatusIcon status={status} />
                        {BOOK_READING_STATUS_LABELS[status]}
                      </DropdownMenuRadioItem>
                    ),
                  )}
                </DropdownMenuRadioGroup>
                {book.status && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={() => void actions.setBookStatus(null)}
                    >
                      <X />
                      Clear status
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {hasFile && (
            <DropdownMenuItem onSelect={() => void actions.download(name)}>
              <Download />
              {item.sourceFileKey ? "Download PDF" : "Download"}
            </DropdownMenuItem>
          )}

          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            className={SETTING_ITEM_CLASS}
            checked={isShared}
            onCheckedChange={(checked) => void actions.setShared(checked)}
          >
            <Share2 />
            Share via link
          </DropdownMenuCheckboxItem>
          {isShared && actions.shareUrl && (
            <DropdownMenuItem
              onSelect={() =>
                actions.shareUrl && void shareLinkCopy.copy(actions.shareUrl)
              }
            >
              <Link2 />
              Copy share link
            </DropdownMenuItem>
          )}
          {hasCover && (
            <DropdownMenuCheckboxItem
              className={SETTING_ITEM_CLASS}
              checked={!item.coverHidden}
              onCheckedChange={(checked) =>
                void actions.setCoverHidden(!checked)
              }
            >
              <ImageIcon />
              Show cover
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuCheckboxItem
            className={SETTING_ITEM_CLASS}
            checked={item.excludeFromPublicRooms ?? false}
            onCheckedChange={(checked) =>
              void actions.setExcludeFromPublicRooms(checked)
            }
          >
            <GlobeLock />
            Exclude from public rooms
          </DropdownMenuCheckboxItem>
          {item.kind && <ShowKindOnHomeItem kind={item.kind} />}
        </>
      )}

      {isAdmin && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-muted-foreground text-xs">
            Admin
          </DropdownMenuLabel>
          <DropdownMenuItem asChild>
            <Link href={`/admin/items/${item.id}`} target="_blank">
              <ScanSearch />
              Inspect
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void idCopy.copy(item.id)}>
            <Fingerprint />
            Copy item ID
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void actions.reanalyse()}>
            <RefreshCw />
            Reanalyse
          </DropdownMenuItem>
        </>
      )}

      {canEdit && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

// Settings sit among plain actions, so their tick goes on the right and their
// icons line up with the rest
const SETTING_ITEM_CLASS =
  "pr-8 pl-2 [&>span:first-child]:right-2 [&>span:first-child]:left-auto [&_svg:not([class*='text-'])]:text-muted-foreground";

/**
 * The home feed rule for the item's whole type, as in Settings → Home feed.
 * Hiding can empty much of the grid at once, so it confirms with an Undo.
 */
function ShowKindOnHomeItem({ kind }: { kind: ItemKind }) {
  const { settings, setHiddenKinds, isSaving } = useHomeFeed();
  const queryClient = useQueryClient();
  if (!settings) return null;
  const { hiddenKinds } = settings;
  const shown = !hiddenKinds.includes(kind);
  // "Web pages", lowercased mid-sentence except the proper noun
  const plural = `${ITEM_KIND_LABELS[kind]}s`.replace(/^(?!Instagram)./, (c) =>
    c.toLowerCase(),
  );

  const toggle = (show: boolean) => {
    setHiddenKinds({
      hiddenKinds: show
        ? hiddenKinds.filter((k) => k !== kind)
        : [...hiddenKinds, kind],
      source: "item_menu",
    });
    if (show) return;
    // Shown now, not on success: the menu closes and unmounts this item, which
    // drops per-call mutation callbacks. A failed save rolls back with its own toast
    toast(`${ITEM_KIND_LABELS[kind]}s hidden from home`, {
      description: "They stay saved and searchable",
      // Twice the default, so there's time to notice the grid change and undo
      duration: 8000,
      action: {
        label: "Undo",
        // Read the rules again, so changes made while the toast was up stay
        // (none after a sign-out cleared the cache, so there's nothing to undo)
        onClick: () => {
          const current =
            queryClient.getQueryData<HomeFeedSettings>(HOME_FEED_QUERY_KEY);
          if (!current) return;
          setHiddenKinds({
            hiddenKinds: current.hiddenKinds.filter((k) => k !== kind),
            source: "item_menu",
          });
        },
      },
    });
  };

  return (
    <DropdownMenuCheckboxItem
      className={SETTING_ITEM_CLASS}
      checked={shown}
      disabled={isSaving}
      onCheckedChange={toggle}
    >
      <House />
      Show {plural} on home
    </DropdownMenuCheckboxItem>
  );
}

type ManualRoom = { id: string; name: string; emoji: string | null };

/** Submenu listing the owner's manual rooms, ticked where the item is in one */
function AddToRoomSub({ item }: { item: Item }) {
  const { addToRoom, removeFromRoom } = useRoomMembership(item.id);
  // null until loaded; "error" when loading failed, retried on the next open
  const [rooms, setRooms] = useState<ManualRoom[] | "error" | null>(null);
  const [isOpen, setIsOpen] = useState(false);

  // Fetched when the submenu first opens, like the dialog's room picker
  useEffect(() => {
    if (!isOpen || rooms !== null) return;
    const controller = new AbortController();
    api
      .get<ManualRoom[]>("/api/v1/rooms?type=manual", {
        signal: controller.signal,
      })
      .then(setRooms)
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") return;
        setRooms("error");
      });
    return () => controller.abort();
  }, [isOpen, rooms]);

  return (
    <DropdownMenuSub
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        if (!open && rooms === "error") setRooms(null);
      }}
    >
      <DropdownMenuSubTrigger>
        <DoorOpen />
        Add to room
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 min-w-44">
        {rooms === null ? (
          <div className="px-2 py-1.5 text-muted-foreground text-sm">
            <IsLoading label="Loading rooms" />
          </div>
        ) : rooms === "error" ? (
          <DropdownMenuItem disabled>Couldn't load rooms</DropdownMenuItem>
        ) : rooms.length === 0 ? (
          <DropdownMenuItem asChild>
            <Link href="/rooms/new">Create a room</Link>
          </DropdownMenuItem>
        ) : (
          rooms.map((room) => {
            const inRoom = (item.rooms ?? []).some((r) => r.id === room.id);
            return (
              <DropdownMenuCheckboxItem
                key={room.id}
                checked={inRoom}
                onCheckedChange={(checked) =>
                  void (checked ? addToRoom(room) : removeFromRoom(room))
                }
              >
                {room.emoji && <span>{room.emoji}</span>}
                <span className="truncate">{room.name}</span>
              </DropdownMenuCheckboxItem>
            );
          })
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function RemoveFromRoomItem({
  itemId,
  room,
}: {
  itemId: string;
  room: CardRoom;
}) {
  const { removeFromRoom } = useRoomMembership(itemId);
  const handleRemove = async () => {
    if (await removeFromRoom(room)) room.onRemoved();
  };

  return (
    <DropdownMenuItem onSelect={() => void handleRemove()}>
      <X />
      Remove from this room
    </DropdownMenuItem>
  );
}
