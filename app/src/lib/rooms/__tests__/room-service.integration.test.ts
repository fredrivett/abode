/// <reference types="vitest/globals" />

import { resetTestDatabase } from "@app/vitest.setup.db";
import type { BookReadingStatus, Prisma } from "@prisma/client";
import {
  buildFilterConditions,
  type ParsedFilters,
} from "@/lib/search/query-builder";
import type { DateOperator, Filter } from "@/lib/search/types";

describe("Room Service Integration", () => {
  // Reset the database before each test to ensure isolation
  beforeEach(async () => {
    await resetTestDatabase();
  });

  const createTestUser = async (email = "test@example.com") => {
    const { write } = await import("@/lib/db");
    return write.user.create({
      data: {
        id: crypto.randomUUID(),
        email,
      },
    });
  };

  const createTestItem = async (
    userId: string,
    overrides: {
      kind?: "image" | "article";
      tags?: string[];
      sourceType?: "upload" | "url";
      excludeFromPublicRooms?: boolean;
    } = {},
  ) => {
    const { write } = await import("@/lib/db");
    return write.item.create({
      data: {
        userId,
        kind: overrides.kind ?? "image",
        sourceType: overrides.sourceType ?? "upload",
        tags: overrides.tags ?? [],
        excludeFromPublicRooms: overrides.excludeFromPublicRooms ?? false,
      },
    });
  };

  const createTestRoom = async (
    userId: string,
    overrides: {
      name?: string;
      type?: "smart" | "manual";
      filters?: Prisma.InputJsonValue;
      visibility?: "private" | "public";
    } = {},
  ) => {
    const { write } = await import("@/lib/db");
    return write.room.create({
      data: {
        userId,
        name: overrides.name ?? "Test Room",
        type: overrides.type ?? "smart",
        filters: overrides.filters ?? [
          { type: "tag", value: "test", negated: false },
        ],
        visibility: overrides.visibility ?? "private",
      },
    });
  };

  describe("getUserSmartRooms", () => {
    it("returns only smart rooms for the user", async () => {
      const user = await createTestUser();
      const { getUserSmartRooms } = await import("@/lib/rooms/room-service");

      // Create a smart room and a manual room
      await createTestRoom(user.id, { type: "smart", name: "Smart Room" });
      await createTestRoom(user.id, { type: "manual", name: "Manual Room" });

      const rooms = await getUserSmartRooms(user.id);

      expect(rooms).toHaveLength(1);
      expect(rooms[0].name).toBe("Smart Room");
      expect(rooms[0].type).toBe("smart");
    });

    it("returns rooms with typed filters", async () => {
      const user = await createTestUser();
      const { getUserSmartRooms } = await import("@/lib/rooms/room-service");

      await createTestRoom(user.id, {
        filters: [
          { type: "tag", value: "travel", negated: false },
          { type: "type", value: "image", negated: false },
        ],
      });

      const rooms = await getUserSmartRooms(user.id);

      expect(rooms[0].filters).toEqual([
        { type: "tag", value: "travel", negated: false },
        { type: "type", value: "image", negated: false },
      ]);
    });

    it("returns empty array when user has no smart rooms", async () => {
      const user = await createTestUser();
      const { getUserSmartRooms } = await import("@/lib/rooms/room-service");

      const rooms = await getUserSmartRooms(user.id);

      expect(rooms).toEqual([]);
    });
  });

  describe("getSmartRoomCount", () => {
    it("counts only smart rooms", async () => {
      const user = await createTestUser();
      const { getSmartRoomCount } = await import("@/lib/rooms/room-service");

      await createTestRoom(user.id, { type: "smart" });
      await createTestRoom(user.id, { type: "smart" });
      await createTestRoom(user.id, { type: "manual" });

      const count = await getSmartRoomCount(user.id);

      expect(count).toBe(2);
    });
  });

  describe("canCreateSmartRoom", () => {
    it("returns true when under limit", async () => {
      const user = await createTestUser();
      const { canCreateSmartRoom, MAX_SMART_ROOMS_PER_USER } = await import(
        "@/lib/rooms/room-service"
      );

      // Create fewer rooms than the limit
      for (let i = 0; i < MAX_SMART_ROOMS_PER_USER - 1; i++) {
        await createTestRoom(user.id, { type: "smart", name: `Room ${i}` });
      }

      const canCreate = await canCreateSmartRoom(user.id);

      expect(canCreate).toBe(true);
    });

    it("returns false when at limit", async () => {
      const user = await createTestUser();
      const { canCreateSmartRoom, MAX_SMART_ROOMS_PER_USER } = await import(
        "@/lib/rooms/room-service"
      );

      // Create exactly the limit of rooms
      for (let i = 0; i < MAX_SMART_ROOMS_PER_USER; i++) {
        await createTestRoom(user.id, { type: "smart", name: `Room ${i}` });
      }

      const canCreate = await canCreateSmartRoom(user.id);

      expect(canCreate).toBe(false);
    });
  });

  describe("loadItemWithDetails", () => {
    it("returns item with imageDetails and locations", async () => {
      const user = await createTestUser();
      const { write } = await import("@/lib/db");
      const { loadItemWithDetails } = await import("@/lib/rooms/room-service");

      const item = await write.item.create({
        data: {
          userId: user.id,
          kind: "image",
          sourceType: "upload",
          tags: ["test"],
          imageDetails: {
            create: {
              objects: ["tree", "sky"],
              colors: [{ name: "blue" }],
            },
          },
          locations: {
            create: {
              source: "exif",
              city: "Paris",
              country: "France",
              userId: user.id,
            },
          },
        },
      });

      const loadedItem = await loadItemWithDetails(item.id, user.id);

      expect(loadedItem).not.toBeNull();
      expect(loadedItem?.imageDetails?.objects).toEqual(["tree", "sky"]);
      expect(loadedItem?.locations).toHaveLength(1);
      expect(loadedItem?.locations[0].city).toBe("Paris");
    });

    it("returns null for non-existent item", async () => {
      const user = await createTestUser();
      const { loadItemWithDetails } = await import("@/lib/rooms/room-service");

      // Use a valid UUID format for non-existent item
      const loadedItem = await loadItemWithDetails(
        "00000000-0000-0000-0000-000000000000",
        user.id,
      );

      expect(loadedItem).toBeNull();
    });

    it("returns null for item belonging to different user", async () => {
      const user1 = await createTestUser("user1@example.com");
      const user2 = await createTestUser("user2@example.com");
      const { loadItemWithDetails } = await import("@/lib/rooms/room-service");

      const item = await createTestItem(user1.id);

      const loadedItem = await loadItemWithDetails(item.id, user2.id);

      expect(loadedItem).toBeNull();
    });
  });

  describe("loadUserItemPages", () => {
    const collectPages = async (userId: string) => {
      const { loadUserItemPages } = await import("@/lib/rooms/room-service");
      const pages = [];
      for await (const page of loadUserItemPages(userId)) pages.push(page);
      return pages;
    };

    it("walks every item exactly once across pages, including createdAt ties", async () => {
      const user = await createTestUser();
      const other = await createTestUser("other@example.com");
      const { write } = await import("@/lib/db");
      const { ROOM_SYNC_PAGE_SIZE } = await import("@/lib/rooms/room-service");

      // Three timestamps for 2 pages + 1 items, so page boundaries land
      // inside runs of equal createdAt and only the id tie-break separates them
      const total = ROOM_SYNC_PAGE_SIZE * 2 + 1;
      await write.item.createMany({
        data: Array.from({ length: total }, (_, i) => ({
          userId: user.id,
          kind: "image" as const,
          createdAt: new Date(Date.UTC(2024, 0, 1 + (i % 3))),
        })),
      });
      await createTestItem(other.id);
      const ownIds = (
        await write.item.findMany({
          where: { userId: user.id },
          select: { id: true },
        })
      )
        .map((item) => item.id)
        .sort();

      const pages = await collectPages(user.id);

      expect(pages.map((page) => page.length)).toEqual([
        ROOM_SYNC_PAGE_SIZE,
        ROOM_SYNC_PAGE_SIZE,
        1,
      ]);
      expect(
        pages
          .flat()
          .map((item) => item.id)
          .sort(),
      ).toEqual(ownIds);
    });

    it("keeps walking when the last item of a page is deleted mid-sync", async () => {
      const user = await createTestUser();
      const { write } = await import("@/lib/db");
      const { loadUserItemPages, ROOM_SYNC_PAGE_SIZE } = await import(
        "@/lib/rooms/room-service"
      );

      await write.item.createMany({
        data: Array.from({ length: ROOM_SYNC_PAGE_SIZE + 10 }, (_, i) => ({
          userId: user.id,
          kind: "image" as const,
          createdAt: new Date(Date.UTC(2024, 0, 1 + i)),
        })),
      });

      const seen: string[] = [];
      for await (const page of loadUserItemPages(user.id)) {
        if (seen.length === 0) {
          // The next page is keyed on this item, so the walk must not need it
          await write.item.delete({ where: { id: page[page.length - 1].id } });
        }
        seen.push(...page.map((item) => item.id));
      }

      expect(seen).toHaveLength(ROOM_SYNC_PAGE_SIZE + 10);
      expect(new Set(seen).size).toBe(seen.length);
    });

    it("loads the fields the matcher reads, not heavy content", async () => {
      const user = await createTestUser();
      const { write } = await import("@/lib/db");
      const readAt = new Date("2024-05-01");
      await write.item.create({
        data: {
          userId: user.id,
          kind: "article",
          title: "Long read",
          articleDetails: { create: { content: "x".repeat(5000), readAt } },
        },
      });

      const [[item]] = await collectPages(user.id);

      expect(item.articleDetails).toEqual({ readAt });
      expect(item).not.toHaveProperty("title");
    });
  });

  describe("syncItemToRooms", () => {
    it("adds item to matching rooms", async () => {
      const user = await createTestUser();
      const { read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      // Create a room that filters for "travel" tag
      const room = await createTestRoom(user.id, {
        filters: [{ type: "tag", value: "travel", negated: false }],
      });

      // Create an item with matching tag
      const item = await createTestItem(user.id, { tags: ["travel"] });

      const result = await syncItemToRooms(item.id, user.id);

      expect(result.added).toBe(1);
      expect(result.removed).toBe(0);

      // Verify item is in the room
      const roomItems = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(roomItems).toHaveLength(1);
      expect(roomItems[0].itemId).toBe(item.id);
    });

    it("removes item from non-matching rooms", async () => {
      const user = await createTestUser();
      const { write, read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      // Create a room and item
      const room = await createTestRoom(user.id, {
        filters: [{ type: "tag", value: "travel", negated: false }],
      });
      const item = await createTestItem(user.id, { tags: ["food"] });

      // Manually add item to room
      await write.roomItem.create({
        data: { roomId: room.id, itemId: item.id },
      });

      // Verify it was added
      const before = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(before).toHaveLength(1);

      // Sync - should remove since tags don't match
      const result = await syncItemToRooms(item.id, user.id);

      expect(result.removed).toBe(1);
      expect(result.added).toBe(0);

      // Verify item was removed
      const after = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(after).toHaveLength(0);
    });

    it("does not add to manual rooms", async () => {
      const user = await createTestUser();
      const { read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      // Create a manual room
      const room = await createTestRoom(user.id, { type: "manual" });
      const item = await createTestItem(user.id, { tags: ["test"] });

      const result = await syncItemToRooms(item.id, user.id);

      expect(result.added).toBe(0);

      // Verify item is not in the room
      const roomItems = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(roomItems).toHaveLength(0);
    });

    it("returns zeros for non-existent item", async () => {
      const user = await createTestUser();
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      // Use a valid UUID format for non-existent item
      const result = await syncItemToRooms(
        "00000000-0000-0000-0000-000000000000",
        user.id,
      );

      expect(result).toEqual({ added: 0, removed: 0 });
    });

    it("adds item to multiple matching rooms in one sync", async () => {
      const user = await createTestUser();
      const { read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      // Three rooms whose filters all match the item, plus one that doesn't
      const roomA = await createTestRoom(user.id, {
        name: "Travel",
        filters: [{ type: "tag", value: "travel", negated: false }],
      });
      const roomB = await createTestRoom(user.id, {
        name: "Europe",
        filters: [{ type: "tag", value: "europe", negated: false }],
      });
      const roomC = await createTestRoom(user.id, {
        name: "Images",
        filters: [{ type: "type", value: "image", negated: false }],
      });
      const roomD = await createTestRoom(user.id, {
        name: "Food",
        filters: [{ type: "tag", value: "food", negated: false }],
      });

      const item = await createTestItem(user.id, {
        kind: "image",
        tags: ["travel", "europe"],
      });

      const result = await syncItemToRooms(item.id, user.id);

      expect(result.added).toBe(3);
      expect(result.removed).toBe(0);

      const roomIds = await read.roomItem.findMany({
        where: { itemId: item.id },
        select: { roomId: true },
      });
      expect(new Set(roomIds.map((ri) => ri.roomId))).toEqual(
        new Set([roomA.id, roomB.id, roomC.id]),
      );
      // Non-matching room excluded
      expect(roomIds.map((ri) => ri.roomId)).not.toContain(roomD.id);
    });

    it("adds to newly matching rooms and drops out of no-longer-matching rooms in one sync", async () => {
      const user = await createTestUser();
      const { write, read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      const travelRoom = await createTestRoom(user.id, {
        name: "Travel",
        filters: [{ type: "tag", value: "travel", negated: false }],
      });
      const foodRoom = await createTestRoom(user.id, {
        name: "Food",
        filters: [{ type: "tag", value: "food", negated: false }],
      });
      const imageRoom = await createTestRoom(user.id, {
        name: "Images",
        filters: [{ type: "type", value: "image", negated: false }],
      });

      // Item currently tagged food + image; pre-seed stale membership in foodRoom
      const item = await createTestItem(user.id, {
        kind: "image",
        tags: ["travel"],
      });
      await write.roomItem.create({
        data: { roomId: foodRoom.id, itemId: item.id },
      });

      // Now item matches travelRoom (new) and imageRoom (new) but not foodRoom (stale)
      const result = await syncItemToRooms(item.id, user.id);

      expect(result.added).toBe(2);
      expect(result.removed).toBe(1);

      const roomIds = await read.roomItem.findMany({
        where: { itemId: item.id },
        select: { roomId: true },
      });
      expect(new Set(roomIds.map((ri) => ri.roomId))).toEqual(
        new Set([travelRoom.id, imageRoom.id]),
      );
      expect(roomIds.map((ri) => ri.roomId)).not.toContain(foodRoom.id);
    });

    it("is a no-op when item is already correctly placed", async () => {
      const user = await createTestUser();
      const { read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      const matchingRoom = await createTestRoom(user.id, {
        name: "Travel",
        filters: [{ type: "tag", value: "travel", negated: false }],
      });
      // A non-matching room the item is correctly absent from
      await createTestRoom(user.id, {
        name: "Food",
        filters: [{ type: "tag", value: "food", negated: false }],
      });

      const item = await createTestItem(user.id, { tags: ["travel"] });

      // First sync places the item correctly
      const first = await syncItemToRooms(item.id, user.id);
      expect(first).toEqual({ added: 1, removed: 0 });

      const membershipRow = await read.roomItem.findFirstOrThrow({
        where: { itemId: item.id, roomId: matchingRoom.id },
      });

      // Second sync should change nothing
      const second = await syncItemToRooms(item.id, user.id);
      expect(second).toEqual({ added: 0, removed: 0 });

      const roomItems = await read.roomItem.findMany({
        where: { itemId: item.id },
      });
      expect(roomItems).toHaveLength(1);
      expect(roomItems[0].roomId).toBe(matchingRoom.id);
      // Existing membership row untouched (not deleted + recreated)
      expect(roomItems[0].addedAt.getTime()).toBe(
        membershipRow.addedAt.getTime(),
      );
    });
  });

  describe("syncRoomItems", () => {
    it("adds matching items to room", async () => {
      const user = await createTestUser();
      const { read } = await import("@/lib/db");
      const { syncRoomItems } = await import("@/lib/rooms/room-service");

      // Create items
      await createTestItem(user.id, { tags: ["travel"] });
      await createTestItem(user.id, { tags: ["travel", "europe"] });
      await createTestItem(user.id, { tags: ["food"] });

      // Create room filtering for "travel"
      const room = await createTestRoom(user.id, {
        filters: [{ type: "tag", value: "travel", negated: false }],
      });

      const result = await syncRoomItems(room.id, user.id);

      expect(result.added).toBe(2);
      expect(result.removed).toBe(0);

      // Verify items in room
      const roomItems = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(roomItems).toHaveLength(2);
    });

    it("removes non-matching items from room", async () => {
      const user = await createTestUser();
      const { write, read } = await import("@/lib/db");
      const { syncRoomItems } = await import("@/lib/rooms/room-service");

      // Create items
      const matchingItem = await createTestItem(user.id, { tags: ["travel"] });
      const nonMatchingItem = await createTestItem(user.id, { tags: ["food"] });

      // Create room
      const room = await createTestRoom(user.id, {
        filters: [{ type: "tag", value: "travel", negated: false }],
      });

      // Manually add both items to room
      await write.roomItem.createMany({
        data: [
          { roomId: room.id, itemId: matchingItem.id },
          { roomId: room.id, itemId: nonMatchingItem.id },
        ],
      });

      const result = await syncRoomItems(room.id, user.id);

      expect(result.added).toBe(0);
      expect(result.removed).toBe(1);

      // Verify only matching item remains
      const roomItems = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(roomItems).toHaveLength(1);
      expect(roomItems[0].itemId).toBe(matchingItem.id);
    });

    it("returns zeros for non-existent room", async () => {
      const user = await createTestUser();
      const { syncRoomItems } = await import("@/lib/rooms/room-service");

      // Use a valid UUID format for non-existent room
      const result = await syncRoomItems(
        "00000000-0000-0000-0000-000000000000",
        user.id,
      );

      expect(result).toEqual({
        addedItemIds: [],
        removedItemIds: [],
        added: 0,
        removed: 0,
      });
    });

    it("returns zeros for manual room", async () => {
      const user = await createTestUser();
      const { syncRoomItems } = await import("@/lib/rooms/room-service");

      const room = await createTestRoom(user.id, { type: "manual" });

      const result = await syncRoomItems(room.id, user.id);

      expect(result).toEqual({
        addedItemIds: [],
        removedItemIds: [],
        added: 0,
        removed: 0,
      });
    });
  });

  const sqlMatchIds = async (
    userId: string,
    parsed: ParsedFilters,
  ): Promise<Set<string>> => {
    const { read } = await import("@/lib/db");
    const { conditions, params } = buildFilterConditions(userId, parsed, {
      alias: "i",
    });
    const rows = await read.$queryRawUnsafe<{ id: string }[]>(
      `SELECT i.id FROM items i WHERE ${conditions.join(" AND ")}`,
      ...params,
    );
    return new Set(rows.map((r) => r.id));
  };

  const membershipIds = async (
    userId: string,
    roomFilters: Filter[],
  ): Promise<Set<string>> => {
    const { write, read } = await import("@/lib/db");
    const { syncRoomItems } = await import("@/lib/rooms/room-service");
    const room = await write.room.create({
      data: {
        userId,
        name: "Parity",
        type: "smart",
        filters: roomFilters as unknown as Prisma.InputJsonValue,
        visibility: "private",
      },
    });
    await syncRoomItems(room.id, userId);
    const members = await read.roomItem.findMany({
      where: { roomId: room.id },
      select: { itemId: true },
    });
    return new Set(members.map((m) => m.itemId));
  };

  const filter = (
    type: Filter["type"],
    value: string,
    negated = false,
  ): Filter => ({ id: `${type}-${value}`, type, value, negated });

  describe("status filter", () => {
    const createBook = async (
      userId: string,
      status: BookReadingStatus | null,
    ) => {
      const { write } = await import("@/lib/db");
      return write.item.create({
        data: {
          userId,
          kind: "book",
          sourceType: "url",
          bookDetails: { create: { status } },
        },
      });
    };

    const createArticle = async (userId: string, readAt: Date | null) => {
      const { write } = await import("@/lib/db");
      return write.item.create({
        data: {
          userId,
          kind: "article",
          sourceType: "url",
          articleDetails: { create: { readAt } },
        },
      });
    };

    it("adds books matching the reading status to a smart room", async () => {
      const user = await createTestUser();
      const { read } = await import("@/lib/db");
      const { syncRoomItems } = await import("@/lib/rooms/room-service");

      const reading = await createBook(user.id, "reading");
      await createBook(user.id, "read");
      await createBook(user.id, null);

      const room = await createTestRoom(user.id, {
        filters: [
          { type: "type", value: "book", negated: false },
          { type: "status", value: "reading", negated: false },
        ],
      });

      const result = await syncRoomItems(room.id, user.id);
      expect(result.added).toBe(1);

      const roomItems = await read.roomItem.findMany({
        where: { roomId: room.id },
      });
      expect(roomItems.map((ri) => ri.itemId)).toEqual([reading.id]);
    });

    it("moves a book between rooms when its status changes", async () => {
      const user = await createTestUser();
      const { write, read } = await import("@/lib/db");
      const { syncItemToRooms } = await import("@/lib/rooms/room-service");

      const readingRoom = await createTestRoom(user.id, {
        name: "Reading",
        filters: [{ type: "status", value: "reading", negated: false }],
      });
      const readRoom = await createTestRoom(user.id, {
        name: "Read",
        filters: [{ type: "status", value: "read", negated: false }],
      });

      const book = await createBook(user.id, "reading");
      await syncItemToRooms(book.id, user.id);

      const before = await read.roomItem.findMany({
        where: { itemId: book.id },
      });
      expect(before.map((ri) => ri.roomId)).toEqual([readingRoom.id]);

      // Finish the book -> should move Reading -> Read
      await write.itemBookDetails.update({
        where: { itemId: book.id },
        data: { status: "read" },
      });
      await syncItemToRooms(book.id, user.id);

      const after = await read.roomItem.findMany({
        where: { itemId: book.id },
      });
      expect(after.map((ri) => ri.roomId)).toEqual([readRoom.id]);
    });

    // Parity guard: the in-memory room matcher and the SQL search path are two
    // implementations of the same status vocabulary. This asserts they agree so
    // they can't silently drift (the bug that let status:reading match every
    // item). Seeds one item per status, then for each filter compares real
    // syncRoomItems membership against a raw query built from the SQL source of
    // truth (buildFilterConditions -> statusMatchSql).
    describe("SQL parity", () => {
      const seedAllStatuses = async (userId: string) => {
        await createBook(userId, "reading");
        await createBook(userId, "read");
        await createBook(userId, "dnf");
        await createBook(userId, "want_to_read");
        await createBook(userId, null);
        await createArticle(userId, new Date("2024-06-15"));
        await createArticle(userId, null);
        // An image: readable-status filters should never match it.
        await createTestItem(userId, { kind: "image" });
      };

      it.each([
        {
          name: "unread",
          roomFilters: [filter("status", "unread")],
          parsed: { status: [{ value: "unread", negated: false }] },
        },
        {
          name: "want_to_read",
          roomFilters: [filter("status", "want_to_read")],
          parsed: { status: [{ value: "want_to_read", negated: false }] },
        },
        {
          name: "reading",
          roomFilters: [filter("status", "reading")],
          parsed: { status: [{ value: "reading", negated: false }] },
        },
        {
          name: "read",
          roomFilters: [filter("status", "read")],
          parsed: { status: [{ value: "read", negated: false }] },
        },
        {
          name: "dnf",
          roomFilters: [filter("status", "dnf")],
          parsed: { status: [{ value: "dnf", negated: false }] },
        },
        {
          name: "negated read",
          roomFilters: [filter("status", "read", true)],
          parsed: { status: [{ value: "read", negated: true }] },
        },
        {
          name: "OR group reading|read",
          roomFilters: [filter("status", "reading|read")],
          parsed: {
            status: [
              { value: "reading", negated: false, orGroup: 0 },
              { value: "read", negated: false, orGroup: 0 },
            ],
          },
        },
        {
          name: "type:book + status:reading",
          roomFilters: [filter("type", "book"), filter("status", "reading")],
          parsed: {
            type: [{ value: "book", negated: false }],
            status: [{ value: "reading", negated: false }],
          },
        },
      ] satisfies {
        name: string;
        roomFilters: Filter[];
        parsed: ParsedFilters;
      }[])(
        "in-memory membership equals SQL search for $name",
        async ({ roomFilters, parsed }) => {
          const user = await createTestUser();
          await seedAllStatuses(user.id);

          const sqlIds = await sqlMatchIds(user.id, parsed);
          const memberIds = await membershipIds(user.id, roomFilters);

          expect(memberIds).toEqual(sqlIds);
        },
      );
    });
  });

  // `@date:` is implemented in SQL for search and in memory for membership, so
  // both are held to the same expected items
  describe("date filter", () => {
    const SAVED = new Date("2024-03-01T09:00:00.000Z");
    const ITEMS: Record<
      string,
      Omit<Prisma.ItemUncheckedCreateInput, "userId" | "sourceType">
    > = {
      // Stored as the picker sends it: local midnight, 23:00 UTC the day before
      "finished 10 June, picked in London": {
        kind: "book",
        bookDetails: {
          create: {
            status: "read",
            finishedAt: new Date("2026-06-09T23:00:00.000Z"),
          },
        },
      },
      "stopped 10 June, picked in San Francisco": {
        kind: "book",
        bookDetails: {
          create: {
            status: "dnf",
            finishedAt: new Date("2026-06-10T07:00:00.000Z"),
          },
        },
      },
      "finished 9 June, by tapping Today late": {
        kind: "book",
        bookDetails: {
          create: {
            status: "read",
            finishedAt: new Date("2026-06-09T21:22:13.512Z"),
          },
        },
      },
      "finished some time in May 2026": {
        kind: "book",
        bookDetails: {
          create: {
            status: "read",
            finishedAt: new Date("2026-05-01"),
            finishedAtPrecision: "month",
          },
        },
      },
      "finished some time in 2025": {
        kind: "book",
        bookDetails: {
          create: {
            status: "read",
            finishedAt: new Date("2025-01-01"),
            finishedAtPrecision: "year",
          },
        },
      },
      "being re-read, finished 10 June before": {
        kind: "book",
        bookDetails: {
          create: { status: "reading", finishedAt: new Date("2026-06-10") },
        },
      },
      "status cleared, finished 10 June": {
        kind: "book",
        bookDetails: {
          create: { status: null, finishedAt: new Date("2026-06-10") },
        },
      },
      "read, no finished date": {
        kind: "book",
        bookDetails: { create: { status: "read" } },
      },
      "photo taken 10 June, late": {
        kind: "image",
        imageDetails: {
          create: { captureDate: new Date("2026-06-10T23:00:00.000Z") },
        },
      },
      "article whose cover was taken 10 June": {
        kind: "article",
        imageDetails: { create: { captureDate: new Date("2026-06-10") } },
      },
      "unclassified, taken 10 June": {
        kind: null,
        imageDetails: { create: { captureDate: new Date("2026-06-10") } },
      },
    };
    const JUNE_10 = [
      "finished 10 June, picked in London",
      "stopped 10 June, picked in San Francisco",
      "photo taken 10 June, late",
    ];
    const JUNE_9 = "finished 9 June, by tapping Today late";
    // A date known to the month or year counts as its first day
    const MAY = "finished some time in May 2026";
    const IN_2025 = "finished some time in 2025";
    const except = (titles: string[]) =>
      Object.keys(ITEMS).filter((title) => !titles.includes(title));

    it.each([
      { operator: "is", value: "2026-06-10", expected: JUNE_10 },
      { operator: "is", value: "2026-06-09", expected: [JUNE_9] },
      {
        operator: "is",
        value: "2026-06-10",
        negated: true,
        expected: except(JUNE_10),
      },
      { operator: "after", value: "2026-06-10", expected: JUNE_10 },
      {
        operator: "before",
        value: "2026-06-09",
        expected: except(JUNE_10),
      },
      {
        operator: "between",
        value: "2026-06-09",
        endDate: "2026-06-11",
        expected: [...JUNE_10, JUNE_9],
      },
      {
        operator: "is",
        value: "2024-03-01",
        expected: except([...JUNE_10, JUNE_9, MAY, IN_2025]),
      },
      { operator: "is", value: "2026-05-01", expected: [MAY] },
      { operator: "is", value: "2026-05-15", expected: [] },
      { operator: "is", value: "2025-01-01", expected: [IN_2025] },
    ] satisfies {
      operator: DateOperator;
      value: string;
      endDate?: string;
      negated?: boolean;
      expected: string[];
    }[])(
      "search and rooms agree on $operator $value (negated: $negated)",
      async ({ operator, value, endDate, negated = false, expected }) => {
        const { write } = await import("@/lib/db");
        const user = await createTestUser();
        const titleById = new Map<string, string>();
        for (const [title, data] of Object.entries(ITEMS)) {
          const item = await write.item.create({
            data: {
              ...data,
              userId: user.id,
              sourceType: "upload",
              createdAt: SAVED,
            },
          });
          titleById.set(item.id, title);
        }
        const titles = (ids: Set<string>) =>
          [...ids].map((id) => titleById.get(id)).sort();

        const found = await sqlMatchIds(user.id, {
          date: [{ operator, value, endDate, negated }],
        });
        const members = await membershipIds(user.id, [
          {
            ...filter("date", value, negated),
            dateOperator: operator,
            endDate,
          },
        ]);

        expect(titles(found)).toEqual([...expected].sort());
        expect(titles(members)).toEqual([...expected].sort());
      },
    );
  });

  describe("getRoomById", () => {
    it("returns room with typed filters", async () => {
      const user = await createTestUser();
      const { getRoomById } = await import("@/lib/rooms/room-service");

      const room = await createTestRoom(user.id, {
        name: "Travel Photos",
        filters: [
          { type: "tag", value: "travel", negated: false },
          { type: "type", value: "image", negated: false },
        ],
      });

      const fetchedRoom = await getRoomById(room.id, user.id);

      expect(fetchedRoom).not.toBeNull();
      expect(fetchedRoom?.name).toBe("Travel Photos");
      expect(fetchedRoom?.filters).toEqual([
        { type: "tag", value: "travel", negated: false },
        { type: "type", value: "image", negated: false },
      ]);
    });

    it("returns null for non-existent room", async () => {
      const user = await createTestUser();
      const { getRoomById } = await import("@/lib/rooms/room-service");

      // Use a valid UUID format for non-existent room
      const room = await getRoomById(
        "00000000-0000-0000-0000-000000000000",
        user.id,
      );

      expect(room).toBeNull();
    });

    it("returns null for room belonging to different user", async () => {
      const user1 = await createTestUser("user1@example.com");
      const user2 = await createTestUser("user2@example.com");
      const { getRoomById } = await import("@/lib/rooms/room-service");

      const room = await createTestRoom(user1.id);

      const fetchedRoom = await getRoomById(room.id, user2.id);

      expect(fetchedRoom).toBeNull();
    });
  });

  describe("listUserRooms", () => {
    it("returns the user's rooms with their item counts", async () => {
      const { write } = await import("@/lib/db");
      const { listUserRooms } = await import("@/lib/rooms/room-service");
      const user = await createTestUser();

      const smart = await createTestRoom(user.id, {
        name: "Smart",
        type: "smart",
      });
      const manual = await createTestRoom(user.id, {
        name: "Manual",
        type: "manual",
      });
      const item = await createTestItem(user.id);
      await write.roomItem.create({
        data: { roomId: manual.id, itemId: item.id },
      });

      const rooms = await listUserRooms(user.id);

      expect(rooms).toHaveLength(2);
      expect(rooms.find((r) => r.id === manual.id)?.itemCount).toBe(1);
      expect(rooms.find((r) => r.id === smart.id)?.itemCount).toBe(0);
    });

    it("filters by room type", async () => {
      const { listUserRooms } = await import("@/lib/rooms/room-service");
      const user = await createTestUser();
      await createTestRoom(user.id, { type: "smart" });
      const manual = await createTestRoom(user.id, { type: "manual" });

      const rooms = await listUserRooms(user.id, "manual");
      expect(rooms.map((r) => r.id)).toEqual([manual.id]);
    });

    it("is scoped to the owner", async () => {
      const { listUserRooms } = await import("@/lib/rooms/room-service");
      const user1 = await createTestUser("u1@example.com");
      const user2 = await createTestUser("u2@example.com");
      await createTestRoom(user2.id);

      expect(await listUserRooms(user1.id)).toEqual([]);
    });
  });
});
