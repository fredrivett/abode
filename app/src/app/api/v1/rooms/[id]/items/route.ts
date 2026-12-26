import { type NextRequest, NextResponse } from "next/server";
import type { Principal } from "@/lib/auth/authenticate-request";
import db, { systemDb } from "@/lib/db";
import { authedRoute } from "@/lib/http/authed-route";
import { decodeItemDateCursor } from "@/lib/items/item-date";
import { createLogger } from "@/lib/logger.server";
import { encodeCursor, parsePageSize } from "@/lib/pagination";
import { captureServerException } from "@/lib/posthog-server";
import { canViewRoom, viewableRoomItemsWhere } from "@/lib/rooms/room-access";
import { listRoomItems, roomItemCursor } from "@/lib/rooms/room-item-order";
import { roomItemSelect, toClientRoomItem } from "@/lib/rooms/room-item-query";

const log = createLogger("api/v1/rooms/[id]/items");

const PAGE_SIZE = 100;

type RouteParams = { params: Promise<{ id: string }> };

/**
 * GET /api/v1/rooms/:id/items - Get paginated items in a room.
 *
 * Mirrors the room page's access: the owner sees every item; anyone else
 * (signed in or not) can page through a public room's publicly viewable
 * items. A private room is a 404 to non-owners, so its existence isn't
 * revealed.
 */
async function handleGET(
  request: NextRequest,
  { params, principal }: RouteParams & { principal: Principal | null },
) {
  try {
    const { id } = await params;
    const user = principal?.user ?? null;
    const viewerId = user?.id ?? null;

    // Public rooms are listed to anyone, so this reads on the system connection
    // and gates access itself (canViewRoom + viewableRoomItemsWhere)
    const room = await systemDb.room.findUnique({
      where: { id },
      select: { id: true, userId: true, visibility: true },
    });

    if (!room || !canViewRoom({ room, viewerId })) {
      return NextResponse.json({ message: "Room not found" }, { status: 404 });
    }
    const isOwner = room.userId === viewerId;

    // Parse pagination params
    const { searchParams } = new URL(request.url);
    const cursorParam = searchParams.get("cursor");
    const cursor = cursorParam ? decodeItemDateCursor(cursorParam) : null;
    // Not the first page instead: the client would append it as duplicates
    if (cursorParam && !cursor) {
      return NextResponse.json({ message: "Invalid cursor" }, { status: 400 });
    }
    const limitParam = searchParams.get("limit");
    const limit = limitParam ? parsePageSize(limitParam) : PAGE_SIZE;

    // Get room items with their associated items
    const roomItems = await listRoomItems({
      // Same shape as the room page's first page, so loaded-more cards render
      // (and size) with all their details
      find: (args) =>
        systemDb.roomItem.findMany({ ...args, select: roomItemSelect }),
      where: viewableRoomItemsWhere({ roomId: room.id, isOwner }),
      cursor,
      take: limit + 1, // Get one extra to determine if there are more
    });

    // Check if there are more results
    const hasMore = roomItems.length > limit;
    const items = hasMore ? roomItems.slice(0, limit) : roomItems;
    const nextCursor = hasMore
      ? encodeCursor(roomItemCursor(items[items.length - 1]))
      : null;

    return NextResponse.json({
      items: items.map((row) => toClientRoomItem(row, { isOwner })),
      nextCursor,
      hasMore,
    });
  } catch (error) {
    log.error({ error }, "Room items fetch error");
    captureServerException(error, undefined, {
      route: "GET /api/v1/rooms/[id]/items",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

/**
 * POST /api/v1/rooms/:id/items - Add an item to a manual room
 */
async function handlePOST(
  request: NextRequest,
  { params, principal }: RouteParams & { principal: Principal },
) {
  try {
    const { id } = await params;
    const { user } = principal;

    const body = await request.json();
    const { itemId } = body;

    if (!itemId || typeof itemId !== "string") {
      return NextResponse.json(
        { message: "Item ID is required" },
        { status: 400 },
      );
    }

    // Check if room exists, belongs to user, and is a manual room
    const room = await db.room.findUnique({
      where: {
        id,
        userId: user.id,
      },
      select: { id: true, type: true },
    });

    if (!room) {
      return NextResponse.json({ message: "Room not found" }, { status: 404 });
    }

    if (room.type !== "manual") {
      return NextResponse.json(
        { message: "Can only add items to manual rooms" },
        { status: 400 },
      );
    }

    // Check if item exists and belongs to user
    const item = await db.item.findUnique({
      where: {
        id: itemId,
        userId: user.id,
      },
      select: { id: true },
    });

    if (!item) {
      return NextResponse.json({ message: "Item not found" }, { status: 404 });
    }

    // Check if already in room
    const existing = await db.roomItem.findUnique({
      where: {
        roomId_itemId: { roomId: id, itemId },
      },
    });

    if (existing) {
      return NextResponse.json(
        { message: "Item already in room" },
        { status: 409 },
      );
    }

    // Create the room item
    const roomItem = await db.roomItem.create({
      data: {
        roomId: id,
        itemId,
      },
      select: {
        id: true,
        addedAt: true,
        room: {
          select: {
            id: true,
            name: true,
            emoji: true,
            slug: true,
            type: true,
            user: {
              select: {
                username: true,
              },
            },
          },
        },
      },
    });

    return NextResponse.json(
      {
        roomItem: {
          id: roomItem.id,
          addedAt: roomItem.addedAt,
        },
        room: {
          id: roomItem.room.id,
          name: roomItem.room.name,
          emoji: roomItem.room.emoji,
          slug: roomItem.room.slug,
          type: roomItem.room.type,
          username: roomItem.room.user.username,
        },
      },
      { status: 201 },
    );
  } catch (error) {
    log.error({ error }, "Add item to room error");
    captureServerException(error, undefined, {
      route: "POST /api/v1/rooms/[id]/items",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/v1/rooms/:id/items - Remove an item from a manual room
 */
async function handleDELETE(
  request: NextRequest,
  { params, principal }: RouteParams & { principal: Principal },
) {
  try {
    const { id } = await params;
    const { user } = principal;

    const body = await request.json();
    const { itemId } = body;

    if (!itemId || typeof itemId !== "string") {
      return NextResponse.json(
        { message: "Item ID is required" },
        { status: 400 },
      );
    }

    // Check if room exists, belongs to user, and is a manual room
    const room = await db.room.findUnique({
      where: {
        id,
        userId: user.id,
      },
      select: { id: true, type: true },
    });

    if (!room) {
      return NextResponse.json({ message: "Room not found" }, { status: 404 });
    }

    if (room.type !== "manual") {
      return NextResponse.json(
        { message: "Can only remove items from manual rooms" },
        { status: 400 },
      );
    }

    // Delete the room item (returns count of deleted records)
    const { count } = await db.roomItem.deleteMany({
      where: {
        roomId: id,
        itemId,
      },
    });

    if (count === 0) {
      return NextResponse.json(
        { message: "Item not in room" },
        { status: 404 },
      );
    }

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    log.error({ error }, "Remove item from room error");
    captureServerException(error, undefined, {
      route: "DELETE /api/v1/rooms/[id]/items",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

export const GET = authedRoute(
  { credentials: "session", allowAnonymous: true },
  handleGET,
);
export const POST = authedRoute({ credentials: "session" }, handlePOST);
export const DELETE = authedRoute({ credentials: "session" }, handleDELETE);
