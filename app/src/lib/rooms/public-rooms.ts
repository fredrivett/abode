import type { Prisma } from "@prisma/client";
import { cache } from "react";
import db from "@/lib/db";
import { itemDateSelect } from "@/lib/items/item-date";
import { publicRoomItemsWhere } from "@/lib/rooms/room-access";
import {
  mergeRoomItems,
  roomItemOrderQueries,
} from "@/lib/rooms/room-item-order";
import {
  ROOM_THUMBNAIL_LIMIT,
  roomThumbnailItemSelect,
  roomThumbnailItemWhere,
} from "@/lib/rooms/room-thumbnails";

const thumbnailQueries = roomItemOrderQueries({
  where: { item: roomThumbnailItemWhere },
});

const thumbnailSelect = {
  id: true,
  addedAt: true,
  item: {
    select: {
      ...roomThumbnailItemSelect,
      ...itemDateSelect,
      imageDetails: { select: { blurDataUrl: true, captureDate: true } },
    },
  },
} satisfies Prisma.RoomItemSelect;

/**
 * A user's public rooms as shown on their profile: newest first, with the
 * count of items a visitor can see and the room's first thumbnail candidates.
 */
export const listPublicRooms = cache(async (userId: string) => {
  const where = {
    userId,
    visibility: "public",
    slug: { not: null },
  } satisfies Prisma.RoomWhereInput;

  const [rooms, ...thumbnailResults] = await Promise.all([
    db.room.findMany({
      where,
      select: {
        id: true,
        name: true,
        emoji: true,
        slug: true,
        type: true,
        _count: {
          select: { roomItems: { where: publicRoomItemsWhere } },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    ...thumbnailQueries.map((query) =>
      db.room.findMany({
        where,
        select: {
          id: true,
          roomItems: {
            ...query,
            take: ROOM_THUMBNAIL_LIMIT,
            select: thumbnailSelect,
          },
        },
      }),
    ),
  ]);

  return rooms.map((room) => ({
    ...room,
    roomItems: mergeRoomItems(
      thumbnailResults.map(
        (result) => result.find(({ id }) => id === room.id)?.roomItems ?? [],
      ),
      ROOM_THUMBNAIL_LIMIT,
    ),
  }));
});
