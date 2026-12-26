import { beforeEach, describe, expect, it, vi } from "vitest";

// Routes resolve the user through getCompletedSignupUser; these tests are for
// a user who has completed signup

const { mockGetUser, mockFindRoom, mockFindItems } = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockFindRoom: vi.fn(),
  mockFindItems: vi.fn(),
}));

const connections = vi.hoisted(() => [] as string[]);

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
}));
vi.mock("@/lib/auth/authenticate-request", () => ({
  authenticateRequest: async () => {
    const { data } = await mockGetUser();
    return data.user ? { user: data.user, method: "cookie" } : null;
  },
}));

vi.mock("@/lib/db", () => {
  const client = {
    room: { findUnique: mockFindRoom },
    roomItem: { findMany: mockFindItems },
  };
  // Each connection records itself, so tests can assert which one was used
  const via = (name: string) =>
    new Proxy(client, {
      get: (models, model: string) =>
        new Proxy(models[model as keyof typeof models], {
          get:
            (ops, op: string) =>
            (...args: unknown[]) => {
              connections.push(name);
              return (ops as Record<string, (...a: unknown[]) => unknown>)[op](
                ...args,
              );
            },
        }),
    });
  return { default: via("db"), systemDb: via("systemDb") };
});

// Serialization is covered by room-item-query's own tests; here we pin that
// the route uses the shared select + serializer (so loaded-more items match
// the page's first page)
const { SHARED_SELECT } = vi.hoisted(() => ({
  SHARED_SELECT: { sharedSelect: true },
}));
vi.mock("@/lib/rooms/room-item-query", () => ({
  roomItemSelect: SHARED_SELECT,
  toClientRoomItem: (row: { id: string }) => ({
    roomItemId: row.id,
    serializedBy: "toClientRoomItem",
  }),
}));

vi.mock("@/lib/posthog-server", () => ({ captureServerException: vi.fn() }));
vi.mock("@/lib/logger.server", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

import { decodeCursor, encodeCursor } from "@/lib/pagination";
import { roomItemCursor } from "@/lib/rooms/room-item-order";
import { GET } from "./route";

const ADDED_AT = new Date("2026-01-01T00:00:00.000Z");

/** Room item rows with uuids ending 1..count, all joined at the same time */
function rows(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    addedAt: ADDED_AT,
    item: {
      kind: "note" as const,
      createdAt: ADDED_AT,
      bookDetails: null,
      imageDetails: null,
    },
  }));
}

/** The distinct access filters the listing's queries were scoped by */
function queriedAccess() {
  const filters = mockFindItems.mock.calls.map(([args]) =>
    JSON.stringify(args.where.AND[0]),
  );
  return [...new Set(filters)].map((filter) => JSON.parse(filter));
}

function get(query = "") {
  return GET(
    new Request(
      `http://localhost/api/v1/rooms/room-1/items${query}`,
    ) as Parameters<typeof GET>[0],
    { params: Promise.resolve({ id: "room-1" }) },
  );
}

function signedInAs(userId: string | null) {
  mockGetUser.mockResolvedValue({
    data: { user: userId ? { id: userId } : null },
  });
}

function roomIs(visibility: "public" | "private") {
  mockFindRoom.mockResolvedValue({ id: "room-1", userId: "owner", visibility });
}

describe("GET /api/v1/rooms/:id/items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connections.length = 0;
    // The listing is several queries merged; the first returns these rows
    mockFindItems
      .mockReset()
      .mockResolvedValue([])
      .mockResolvedValueOnce(rows(2));
  });

  it("lists on the system connection, gating access itself", async () => {
    signedInAs(null);
    roomIs("public");
    await get();
    expect(new Set(connections)).toEqual(new Set(["systemDb"]));
  });

  it("gives the owner every item of their private room", async () => {
    signedInAs("owner");
    roomIs("private");
    const res = await get();
    expect(res.status).toBe(200);
    expect(queriedAccess()).toEqual([{ roomId: "room-1" }]);
    expect((await res.json()).items).toHaveLength(2);
  });

  it("lets a signed-out visitor page a public room's publicly viewable items", async () => {
    signedInAs(null);
    roomIs("public");
    const [last] = rows(1);
    const res = await get(`?cursor=${encodeCursor(roomItemCursor(last))}`);
    expect(res.status).toBe(200);
    // Every query continues after the cursor's item
    for (const [args] of mockFindItems.mock.calls) {
      expect(JSON.stringify(args.where)).toContain(last.id);
    }
    const access = {
      roomId: "room-1",
      item: { excludeFromPublicRooms: false },
    };
    expect(queriedAccess()).toEqual([access]);
  });

  it.each([
    ["isn't one of ours", "ri-9"],
    [
      "has a date that doesn't exist",
      encodeCursor({
        ...roomItemCursor(rows(1)[0]),
        addedAt: "2026-02-30T00:00:00.000Z",
      }),
    ],
  ])("400s a cursor that %s, not restarting the list", async (_, cursor) => {
    signedInAs(null);
    roomIs("public");
    expect((await get(`?cursor=${cursor}`)).status).toBe(400);
    expect(mockFindItems).not.toHaveBeenCalled();
  });

  it("returns at least one item whatever the limit", async () => {
    signedInAs("owner");
    roomIs("public");
    const res = await get("?limit=0");
    expect(res.status).toBe(200);
    expect((await res.json()).items).toHaveLength(1);
  });

  it("filters to publicly viewable items for another signed-in user", async () => {
    signedInAs("someone-else");
    roomIs("public");
    await get();
    const access = {
      roomId: "room-1",
      item: { excludeFromPublicRooms: false },
    };
    expect(queriedAccess()).toEqual([access]);
  });

  it("404s a private room for anyone but its owner", async () => {
    roomIs("private");
    for (const viewer of [null, "someone-else"]) {
      signedInAs(viewer);
      expect((await get()).status).toBe(404);
    }
    expect(mockFindItems).not.toHaveBeenCalled();
  });

  it("queries with the shared select and serializes with the shared serializer", async () => {
    signedInAs(null);
    roomIs("public");
    const res = await get();
    expect(mockFindItems.mock.calls[0][0].select).toBe(SHARED_SELECT);
    expect((await res.json()).items).toEqual([
      { roomItemId: rows(2)[1].id, serializedBy: "toClientRoomItem" },
      { roomItemId: rows(2)[0].id, serializedBy: "toClientRoomItem" },
    ]);
  });

  it("returns a page and the cursor for the next when there are more", async () => {
    signedInAs("owner");
    roomIs("public");
    mockFindItems
      .mockReset()
      .mockResolvedValue([])
      .mockResolvedValueOnce(rows(101));
    const body = await (await get()).json();
    expect(body.items).toHaveLength(100);
    expect(body.hasMore).toBe(true);
    // Same joined date, so ids run 101 down to 2
    expect(decodeCursor(body.nextCursor)).toEqual({
      addedAt: ADDED_AT.toISOString(),
      createdAt: ADDED_AT.toISOString(),
      id: rows(2)[1].id,
    });
  });

  it("404s a room that doesn't exist", async () => {
    signedInAs("owner");
    mockFindRoom.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });
});
