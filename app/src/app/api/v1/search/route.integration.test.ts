/// <reference types="vitest/globals" />

import { resetTestDatabase } from "@app/vitest.setup.db";
import type { ItemKind, Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { itemDateSelect } from "@/lib/items/item-date";
import { listRoomItems } from "@/lib/rooms/room-item-order";
import { recordViewer } from "@/lib/viewer-context";

const USER_ID = crypto.randomUUID();

vi.mock("@/lib/auth/authenticate-request", () => ({
  authenticateRequest: async () => {
    // As the real one does, so row level security lets the user's rows through
    recordViewer(USER_ID);
    return { user: { id: USER_ID }, method: "cookie" };
  },
}));
vi.mock("@/lib/milestones", () => ({ markMilestoneComplete: vi.fn() }));
vi.mock("@/lib/posthog-server", () => ({
  captureServerException: vi.fn(),
  getPostHogClient: () => null,
}));

const TIE = new Date("2026-05-01T00:00:00.000Z");

// Named for where each belongs, in order; saved dates alone disagree
const ITEMS: {
  title: string;
  id?: string;
  kind: ItemKind | null;
  saved: string | Date;
  book?: Prisma.ItemBookDetailsCreateWithoutItemInput;
  taken?: string;
}[] = [
  {
    title: "book finished last month, saved years ago",
    kind: "book",
    saved: "2020-01-01",
    book: { status: "read", finishedAt: new Date("2026-06-01") },
  },
  {
    title: "photo taken last month, saved years ago",
    kind: "image",
    saved: "2020-02-01",
    taken: "2026-05-10",
  },
  {
    title: "image saved as a book was finished",
    kind: "image",
    saved: TIE,
  },
  {
    title: "book finished as an image was saved",
    kind: "book",
    saved: "2021-01-01",
    book: { status: "read", finishedAt: TIE },
  },
  {
    title: "read, no finished date",
    kind: "book",
    saved: "2026-04-01",
    book: { status: "read" },
  },
  {
    title: "being re-read, with its old finished date",
    kind: "book",
    saved: "2026-03-01",
    book: { status: "reading", finishedAt: new Date("2018-01-01") },
  },
  {
    title: "status cleared, with its old finished date",
    kind: "book",
    saved: "2026-02-15",
    book: { status: null, finishedAt: new Date("2018-01-01") },
  },
  {
    title: "unclassified, with a capture date",
    kind: null,
    saved: "2026-02-14",
    taken: "2017-01-01",
  },
  {
    title: "stopped reading",
    kind: "book",
    saved: "2022-01-01",
    book: { status: "dnf", finishedAt: new Date("2026-02-01") },
  },
  {
    title: "article whose cover has a capture date",
    kind: "article",
    saved: "2026-01-15",
    taken: "2017-01-01",
  },
  // Same saved date throughout, so pages split inside a tie
  ...Array.from({ length: 30 }, (_, i) => ({
    title: `note ${i + 1}`,
    id: `00000000-0000-4000-8000-${String(30 - i).padStart(12, "0")}`,
    kind: "note" as const,
    saved: "2025-01-01",
  })),
  {
    title: "photo taken years ago, saved today",
    kind: "image",
    saved: "2026-12-02",
    taken: "2019-06-01",
  },
  {
    title: "book finished years ago, saved today",
    kind: "book",
    saved: "2026-12-01",
    book: { status: "read", finishedAt: new Date("2019-01-01") },
  },
];

describe("filter-only search order", () => {
  let roomId: string;

  beforeAll(async () => {
    await resetTestDatabase();
    const { write } = await import("@/lib/db");
    await write.user.create({
      data: { id: USER_ID, email: "search@example.com" },
    });
    const room = await write.room.create({
      data: { userId: USER_ID, name: "Same items", type: "manual" },
    });
    roomId = room.id;
    for (const { title, id, kind, saved, book, taken } of [
      ...ITEMS,
    ].reverse()) {
      const savedAt = new Date(saved);
      await write.item.create({
        data: {
          id,
          userId: USER_ID,
          title,
          kind,
          sourceType: "upload",
          tags: ["ordered"],
          createdAt: savedAt,
          ...(book && { bookDetails: { create: book } }),
          ...(taken && {
            imageDetails: { create: { captureDate: new Date(taken) } },
          }),
          // The room item shares the item's id, so rooms break ties alike
          roomItems: { create: { id, roomId, addedAt: savedAt } },
        },
      });
    }
  });

  /** Titles from every page of a search, following each page's cursor */
  async function search(filter: string) {
    const { GET } = await import("./route");
    const titles: string[] = [];
    let cursor: string | undefined;
    do {
      const url = new URL(`http://localhost/api/v1/search?${filter}`);
      if (cursor) url.searchParams.set("cursor", cursor);
      const page = await (await GET(new NextRequest(url))).json();
      titles.push(...page.items.map((item: { title: string }) => item.title));
      cursor = page.cursor;
    } while (cursor && titles.length <= ITEMS.length);
    return titles;
  }

  const expected = ITEMS.map(({ title }) => title);

  test("orders by date finished or taken, the rest by saved date", async () => {
    expect(await search("tag=ordered")).toEqual(expected);
  });

  test("matches the order of a room with the same items", async () => {
    const { read } = await import("@/lib/db");
    const rows = await listRoomItems({
      find: (args) =>
        read.roomItem.findMany({
          ...args,
          select: {
            id: true,
            addedAt: true,
            item: { select: { ...itemDateSelect, title: true } },
          },
        }),
      where: { roomId },
      take: ITEMS.length,
    });
    expect(rows.map(({ item }) => item.title)).toEqual(expected);
  });
});
