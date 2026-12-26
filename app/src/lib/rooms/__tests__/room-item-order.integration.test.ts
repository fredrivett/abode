/// <reference types="vitest/globals" />

import { resetTestDatabase } from "@app/vitest.setup.db";
import type { ItemKind, Prisma } from "@prisma/client";
import { decodeItemDateCursor } from "@/lib/items/item-date";
import { encodeCursor } from "@/lib/pagination";
import { viewableRoomItemsWhere } from "@/lib/rooms/room-access";
import { listRoomItems, roomItemCursor } from "@/lib/rooms/room-item-order";

const TIE = new Date("2026-05-01T00:00:00.000Z");
const SAVED = new Date("2025-06-01T00:00:00.000Z");

// Named for where each belongs, in room order; joined dates alone disagree
const ITEMS: {
  title: string;
  id?: string;
  joined: string | Date;
  saved?: Date;
  book?: Prisma.ItemBookDetailsCreateWithoutItemInput;
  taken?: Date;
  kind?: ItemKind | null;
  hidden?: boolean;
}[] = [
  {
    title: "finished last month, joined years ago",
    joined: "2020-01-01",
    book: { status: "read", finishedAt: new Date("2026-06-01") },
  },
  {
    title: "opted out of public rooms",
    joined: "2026-05-20",
    hidden: true,
  },
  {
    title: "photo taken last month, joined years ago",
    joined: "2020-02-01",
    taken: new Date("2026-05-10"),
  },
  {
    title: "image tied with a finished book, higher id",
    id: "ffffffff-0000-4000-8000-000000000000",
    joined: TIE,
  },
  {
    title: "book finished as the image joined",
    id: "88888888-0000-4000-8000-000000000000",
    joined: "2021-01-01",
    book: { status: "read", finishedAt: TIE },
  },
  {
    title: "photo taken as the image joined",
    id: "77777777-0000-4000-8000-000000000000",
    joined: "2026-11-01",
    taken: TIE,
  },
  {
    title: "image tied with a finished book, lower id",
    id: "11111111-0000-4000-8000-000000000000",
    joined: TIE,
  },
  {
    title: "read, no finished date",
    joined: "2026-04-01",
    book: { status: "read" },
  },
  // A smart room filled from the library gives every item one joined date
  {
    title: "filled together, saved later, lower id",
    id: "22222222-0000-4000-8000-000000000000",
    joined: "2026-03-15",
    saved: new Date("2025-08-01"),
  },
  {
    title: "filled together, saved earlier, higher id",
    id: "eeeeeeee-0000-4000-8000-000000000000",
    joined: "2026-03-15",
    saved: new Date("2025-07-01"),
  },
  {
    title: "being re-read, with its old finished date",
    joined: "2026-03-01",
    book: { status: "reading", finishedAt: new Date("2018-01-01") },
  },
  {
    title: "status cleared, with its old finished date",
    joined: "2026-02-15",
    book: { status: null, finishedAt: new Date("2018-01-01") },
  },
  {
    title: "unclassified, with a capture date",
    joined: "2026-02-14",
    kind: null,
    taken: new Date("2017-01-01"),
  },
  {
    title: "unclassified, with a finished date",
    joined: "2026-02-13",
    kind: null,
    book: { status: "read", finishedAt: new Date("2017-01-01") },
  },
  {
    title: "stopped reading",
    joined: "2022-01-01",
    book: { status: "dnf", finishedAt: new Date("2026-02-01") },
  },
  {
    title: "article whose cover has a capture date",
    joined: "2026-01-15",
    kind: "article",
    taken: new Date("2017-01-01"),
  },
  { title: "older image", joined: "2026-01-01" },
  {
    title: "photo taken years ago, joined today",
    joined: "2026-12-02",
    taken: new Date("2019-06-01"),
  },
  {
    title: "finished years ago, joined today",
    joined: "2026-12-01",
    book: { status: "read", finishedAt: new Date("2019-01-01") },
  },
];

const titles = (items: typeof ITEMS) => items.map(({ title }) => title);
const visibleItems = ITEMS.filter(({ hidden }) => !hidden);

describe("room item order", () => {
  let userId: string;
  let roomId: string;

  beforeAll(async () => {
    await resetTestDatabase();
    const { write } = await import("@/lib/db");
    userId = crypto.randomUUID();
    await write.user.create({
      data: { id: userId, email: "order@example.com", username: "orderer" },
    });
    const room = await write.room.create({
      data: {
        userId,
        name: "Shelf",
        slug: "shelf",
        type: "manual",
        visibility: "public",
      },
    });
    roomId = room.id;
    // Inserted out of order, so insertion order can't pass for room order
    for (const { title, id, joined, saved, book, taken, kind, hidden } of [
      ...ITEMS,
    ].reverse()) {
      await write.item.create({
        data: {
          userId,
          title,
          kind: kind === undefined ? (book ? "book" : "image") : kind,
          sourceType: "upload",
          coverFileKey: title,
          createdAt: saved ?? SAVED,
          excludeFromPublicRooms: hidden ?? false,
          ...(book && { bookDetails: { create: book } }),
          ...(taken && { imageDetails: { create: { captureDate: taken } } }),
          roomItems: { create: { id, roomId, addedAt: new Date(joined) } },
        },
      });
    }
  });

  /** Every page of the room, following each page's cursor to the next */
  async function walk({ size, isOwner }: { size: number; isOwner: boolean }) {
    const { read } = await import("@/lib/db");
    const seen: (string | null)[] = [];
    let cursor: ReturnType<typeof decodeItemDateCursor> = null;
    // One request more than needed at most, so a stuck cursor still ends
    for (let page = 0; page <= ITEMS.length; page++) {
      const rows = await listRoomItems({
        find: (args) =>
          read.roomItem.findMany({
            ...args,
            select: {
              id: true,
              addedAt: true,
              item: {
                select: {
                  title: true,
                  kind: true,
                  createdAt: true,
                  bookDetails: true,
                  imageDetails: true,
                },
              },
            },
          }),
        where: viewableRoomItemsWhere({ roomId, isOwner }),
        cursor,
        take: size,
      });
      seen.push(...rows.map((row) => row.item.title));
      if (rows.length < size) break;
      cursor = decodeItemDateCursor(
        encodeCursor(roomItemCursor(rows[size - 1])),
      );
    }
    return seen;
  }

  test("orders by date finished or taken, the rest by joined date", async () => {
    expect(await walk({ size: 100, isOwner: true })).toEqual(titles(ITEMS));
  });

  test.each([1, 2, 3])("keeps the order across pages of %i", async (size) => {
    expect(await walk({ size, isOwner: true })).toEqual(titles(ITEMS));
  });

  test("keeps opted-out items from visitors on every page", async () => {
    expect(await walk({ size: 2, isOwner: false })).toEqual(
      titles(visibleItems),
    );
  });

  test("profile cards preview the first items of the room", async () => {
    const { listPublicRooms } = await import("@/lib/rooms/public-rooms");
    const [room] = await listPublicRooms(userId);
    expect(room.roomItems.map(({ item }) => item.coverFileKey)).toEqual(
      titles(visibleItems).slice(0, 4),
    );
  });
});
