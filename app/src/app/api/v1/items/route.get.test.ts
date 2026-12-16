import { beforeEach, describe, expect, it, vi } from "vitest";

// Routes resolve the user through getCompletedSignupUser; these tests are for
// a user who has completed signup

const m = vi.hoisted(() => ({
  getUser: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  findUser: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
}));
vi.mock("@/lib/auth/authenticate-request", () => ({
  authenticateRequest: async () => {
    const { data } = await (() => m.getUser())();
    return data.user ? { user: data.user, method: "cookie" } : null;
  },
}));
vi.mock("@/lib/db", () => ({
  default: {
    item: { findMany: m.findMany, count: m.count },
    user: { findUnique: m.findUser },
  },
}));
vi.mock("@/lib/items/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/items/query")>()),
  transformItem: (item: { id: string }) => ({ id: item.id }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/posthog-server", () => ({ captureServerException: vi.fn() }));
vi.mock("@/lib/logger.server", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

import { encodeCursor } from "@/lib/pagination";
import { GET } from "./route";

const USER = "user-1";
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function call(query: string) {
  const request = {
    url: `http://localhost/api/v1/items?${query}`,
  } as unknown as Parameters<typeof GET>[0];
  return GET(request);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
});

describe("GET /api/v1/items?ids=", () => {
  it("returns just the named items, scoped to the caller", async () => {
    m.findMany.mockResolvedValue([{ id: uuid(1) }]);

    const response = await call(`ids=${uuid(1)},${uuid(2)}`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [{ id: uuid(1) }] });
    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [uuid(1), uuid(2)] }, userId: USER },
      }),
    );
    // No pagination or total for a by-id fetch
    expect(m.count).not.toHaveBeenCalled();
  });

  it.each([
    ["more than 50 ids", Array.from({ length: 51 }, (_, i) => uuid(i))],
    ["an id that isn't a uuid", [uuid(1), "nope"]],
    ["no ids", [""]],
    ["an empty id", [uuid(1), ""]],
  ])("rejects %s", async (_, ids) => {
    const response = await call(`ids=${ids.join(",")}`);

    expect(response.status).toBe(400);
    expect(m.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/items (home grid)", () => {
  it("leaves out the kinds hidden from home, but keeps items with no kind yet", async () => {
    m.findUser.mockResolvedValue({ homeHiddenKinds: ["document"] });
    m.findMany.mockResolvedValue([{ id: uuid(1) }]);
    m.count.mockResolvedValue(1);

    const response = await call("limit=20");

    expect(response.status).toBe(200);
    const where = {
      userId: USER,
      OR: [{ kind: null }, { kind: { notIn: ["document"] } }],
    };
    expect(m.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    // The count matches the grid, so "Showing all N items" stays honest
    expect(m.count).toHaveBeenCalledWith({ where });
  });

  it("keeps hidden kinds out of later pages too", async () => {
    m.findUser.mockResolvedValue({ homeHiddenKinds: ["document"] });
    m.findMany.mockResolvedValue([]);
    const cursor = encodeCursor({
      addedAt: "2026-01-01T00:00:00.000Z",
      id: uuid(9),
    });

    await call(`limit=20&cursor=${encodeURIComponent(cursor)}`);

    // Both the home filter and the cursor are an OR; a spread would drop one
    const { where } = m.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([
      {
        userId: USER,
        OR: [{ kind: null }, { kind: { notIn: ["document"] } }],
      },
      expect.objectContaining({ OR: expect.any(Array) }),
    ]);
  });

  it("filters nothing when no kinds are hidden", async () => {
    m.findUser.mockResolvedValue({ homeHiddenKinds: [] });
    m.findMany.mockResolvedValue([]);
    m.count.mockResolvedValue(0);

    await call("limit=20");

    expect(m.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER } }),
    );
  });
});
