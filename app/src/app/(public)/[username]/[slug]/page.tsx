import type { RoomType, RoomVisibility } from "@prisma/client";
import { notFound } from "next/navigation";
import { cache } from "react";
import { signOut } from "@/lib/actions/auth";
import db from "@/lib/db";
import { encodeCursor } from "@/lib/pagination";
import { canViewRoom, viewableRoomItemsWhere } from "@/lib/rooms/room-access";
import { listRoomItems, roomItemCursor } from "@/lib/rooms/room-item-order";
import { roomItemSelect, toClientRoomItem } from "@/lib/rooms/room-item-query";
import type { Filter } from "@/lib/search/types";
import { publicContentSeo } from "@/lib/seo/indexing";
import { getAuthenticatedUser } from "@/lib/user";
import { RoomPageClient } from "./_components/room-page-client";

type Props = {
  params: Promise<{ username: string; slug: string }>;
};

// Parse and validate the username from the route param
// Returns the username without @ prefix, or null if invalid (missing @ prefix)
function parseUsername(rawUsername: string): string | null {
  // Next.js passes URL-encoded params, so %40 needs to be decoded to @
  const decoded = decodeURIComponent(rawUsername);
  if (!decoded.startsWith("@")) {
    return null;
  }
  return decoded.slice(1);
}

const getUser = cache(async (username: string) => {
  return db.user.findFirst({
    where: {
      username: {
        equals: username,
        mode: "insensitive",
      },
    },
    select: {
      id: true,
      username: true,
      firstName: true,
      lastName: true,
      avatarUrl: true,
      allowSearchIndexing: true,
    },
  });
});

const getRoom = cache(async (userId: string, slug: string) => {
  return db.room.findFirst({
    where: {
      userId,
      slug: {
        equals: slug,
        mode: "insensitive",
      },
    },
    select: {
      id: true,
      name: true,
      emoji: true,
      slug: true,
      type: true,
      filters: true,
      visibility: true,
      autoKind: true,
      createdAt: true,
      updatedAt: true,
      userId: true,
      _count: {
        select: { roomItems: true },
      },
    },
  });
});

/**
 * The room at this URL and its owner, or null when either doesn't exist or the
 * viewer may not see it. The page and its metadata both go through this, so a
 * private room can't leak its name through the <title>.
 */
const getViewableRoom = cache(async (rawUsername: string, slug: string) => {
  const username = parseUsername(rawUsername);
  if (!username) return null;
  const user = await getUser(username);
  if (!user) return null;
  const room = await getRoom(user.id, slug);
  if (!room) return null;
  const currentUser = await getAuthenticatedUser();
  if (!canViewRoom({ room, viewerId: currentUser?.id ?? null })) return null;
  return { username, user, room, currentUser };
});

export async function generateMetadata({ params }: Props) {
  const { username: rawUsername, slug } = await params;
  const viewable = await getViewableRoom(rawUsername, slug);
  if (!viewable) return { title: "Room not found" };
  const { username, user, room } = viewable;

  return {
    title: `${room.name} | @${user.username} | abode`,
    description: `${room.name} - a room by @${user.username}`,
    ...publicContentSeo({
      ownerAllowsIndexing: user.allowSearchIndexing,
      isPublic: room.visibility === "public",
      path: `/@${user.username ?? username}/${room.slug ?? slug}`,
    }),
  };
}

export default async function RoomPage({ params }: Props) {
  const { username: rawUsername, slug } = await params;
  const viewable = await getViewableRoom(rawUsername, slug);
  if (!viewable) notFound();
  const { user, room, currentUser } = viewable;
  const isOwner = currentUser?.id === room.userId;

  const PAGE_SIZE = 100;

  // Non-owners only see publicly viewable items (see viewableRoomItemsWhere)
  const roomItems = await listRoomItems({
    find: (args) => db.roomItem.findMany({ ...args, select: roomItemSelect }),
    where: viewableRoomItemsWhere({ roomId: room.id, isOwner }),
    take: PAGE_SIZE + 1,
  });

  const hasMore = roomItems.length > PAGE_SIZE;
  const paginatedRoomItems = hasMore
    ? roomItems.slice(0, PAGE_SIZE)
    : roomItems;
  const nextCursor = hasMore
    ? encodeCursor(
        roomItemCursor(paginatedRoomItems[paginatedRoomItems.length - 1]),
      )
    : null;

  // Count only what the viewer can actually see: the grid filters out excluded
  // items for non-owners (above), so the header count must use the same
  // predicate or it reveals that hidden items exist.
  const itemCount = isOwner
    ? room._count.roomItems
    : await db.roomItem.count({
        where: viewableRoomItemsWhere({ roomId: room.id, isOwner }),
      });

  const roomForClient = {
    id: room.id,
    name: room.name,
    emoji: room.emoji,
    slug: room.slug,
    type: room.type as RoomType,
    filters: room.filters as Filter[] | null,
    visibility: room.visibility as RoomVisibility,
    autoKind: room.autoKind,
    createdAt: room.createdAt.toISOString(),
    updatedAt: room.updatedAt.toISOString(),
    itemCount,
  };

  const itemsForClient = paginatedRoomItems.map((row) =>
    toClientRoomItem(row, { isOwner }),
  );

  return (
    <RoomPageClient
      room={roomForClient}
      initialItems={itemsForClient}
      initialCursor={nextCursor}
      initialHasMore={hasMore}
      isOwner={isOwner}
      isAuthenticated={!!currentUser}
      userId={currentUser?.id ?? null}
      email={currentUser?.email ?? null}
      firstName={currentUser?.firstName ?? null}
      lastName={currentUser?.lastName ?? null}
      username={currentUser?.username ?? null}
      avatarUrl={currentUser?.avatarUrl ?? null}
      availableInvites={currentUser?.availableInvites ?? 0}
      signOutAction={currentUser ? signOut : undefined}
      roomOwner={{
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        avatarUrl: user.avatarUrl,
      }}
    />
  );
}
