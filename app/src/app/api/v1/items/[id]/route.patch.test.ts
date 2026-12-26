import { beforeEach, describe, expect, it, vi } from "vitest";

// Routes resolve the user through getCompletedSignupUser; these tests are for
// a user who has completed signup

// P1 regression guard: changing a book's reading status must re-sync smart-room
// (incl. auto book shelf) membership. Reading-status writes weren't in
// `filterRelevantFieldsChanged`, so a finished book stayed in the Reading shelf.

const {
  mockGetUser,
  mockItemFind,
  mockItemUpdate,
  mockBookUpsert,
  mockArticleUpsert,
  mockArticleFind,
  mockTrigger,
  mockOpenAiConfigured,
  mockNoteUpsert,
  mockTweetFind,
  mockResolveCover,
} = vi.hoisted(() => ({
  mockGetUser: vi.fn(),
  mockItemFind: vi.fn(),
  mockItemUpdate: vi.fn(),
  mockBookUpsert: vi.fn(),
  mockArticleUpsert: vi.fn(),
  mockArticleFind: vi.fn(),
  mockTrigger: vi.fn(),
  mockOpenAiConfigured: vi.fn(() => false),
  mockNoteUpsert: vi.fn(),
  mockTweetFind: vi.fn(),
  mockResolveCover: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
}));
vi.mock("@/lib/auth/authenticate-request", () => ({
  authenticateRequest: async () => {
    const { data } = await mockGetUser();
    return data.user ? { user: data.user, method: "cookie" } : null;
  },
}));

vi.mock("@/lib/db", () => ({
  default: {
    item: { findUnique: mockItemFind, update: mockItemUpdate },
    itemBookDetails: {
      upsert: mockBookUpsert,
      findUnique: vi.fn().mockResolvedValue(null),
    },
    itemArticleDetails: {
      upsert: mockArticleUpsert,
      findUnique: mockArticleFind,
    },
    itemNoteDetails: { upsert: mockNoteUpsert },
    itemTwitterDetails: { updateMany: vi.fn(), findFirst: mockTweetFind },
  },
}));
vi.mock("@/lib/embeddings", () => ({
  isOpenAiConfigured: mockOpenAiConfigured,
}));

vi.mock("@trigger.dev/sdk", () => ({ tasks: { trigger: mockTrigger } }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/posthog-server", () => ({ captureServerException: vi.fn() }));
vi.mock("@/lib/logger.server", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/items/query", () => ({
  itemSelect: {},
  transformItem: (item: unknown) => item,
}));
vi.mock("@/lib/milestones", () => ({ markMilestoneComplete: vi.fn() }));
vi.mock("@/lib/milestones/conditions", () => ({
  shouldCompleteAddFirstTag: () => false,
  shouldCompleteSeeAiAnalysis: () => false,
}));
vi.mock("@/lib/twitter/cover", () => ({
  resolveTweetCoverFileKey: mockResolveCover,
}));
vi.mock("@/lib/items/delete-item", () => ({ deleteOwnedItem: vi.fn() }));

import { PATCH } from "./route";

// Trigger.dev configured unless a test clears it
beforeEach(() => {
  vi.stubEnv("TRIGGER_SECRET_KEY", "tr_test");
});

function patch(body: unknown) {
  return PATCH(
    new Request("http://localhost/api/v1/items/item-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
    { params: Promise.resolve({ id: "item-1" }) },
  );
}

const syncCalls = () =>
  mockTrigger.mock.calls.filter((c) => c[0] === "sync-item-to-rooms");

describe("PATCH /api/v1/items/:id — room sync on reading-status change", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "owner" } } });
    mockItemUpdate.mockResolvedValue({ id: "item-1" });
    mockBookUpsert.mockResolvedValue({ itemId: "item-1", status: "read" });
  });

  it.each([
    ["reading status", { status: "read" }],
    ["finished date", { finishedAt: "2026-06-10T00:00:00.000Z" }],
    ["cleared finished date", { finishedAt: null }],
  ])("re-syncs rooms when a book's %s changes", async (_, bookReading) => {
    mockItemFind.mockResolvedValue({
      id: "item-1",
      userId: "owner",
      kind: "book",
      sourceType: "url",
      excludeFromPublicRooms: false,
      tags: [],
      userTags: [],
      sharedAt: null,
    });

    const res = await patch({ bookReading });

    expect(res.status).toBe(200);
    expect(syncCalls()).toHaveLength(1);
    expect(syncCalls()[0][1]).toEqual({ itemId: "item-1", userId: "owner" });
  });

  it("does not re-sync rooms for a non-filter update (notes only)", async () => {
    mockItemFind.mockResolvedValue({
      id: "item-1",
      userId: "owner",
      kind: "book",
      sourceType: "url",
      excludeFromPublicRooms: false,
      tags: [],
      userTags: [],
      sharedAt: null,
    });

    const res = await patch({ notes: "just a note" });

    expect(res.status).toBe(200);
    expect(syncCalls()).toHaveLength(0);
  });
});

describe("PATCH /api/v1/items/:id — server-owned fields", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "owner" } } });
    mockItemUpdate.mockResolvedValue({ id: "item-1" });
    mockItemFind.mockResolvedValue({
      id: "item-1",
      userId: "owner",
      kind: "image",
      sourceType: "upload",
      excludeFromPublicRooms: false,
      tags: [],
      userTags: [],
      sharedAt: null,
    });
  });

  it("never writes storage keys, processing state, source or AI tags from the body", async () => {
    const res = await patch({
      title: "Renamed",
      fileKey: "victim/photo.jpg",
      coverFileKey: "victim/cover.jpg",
      processingStatus: "completed",
      sourceType: "url",
      sourceUrl: "https://example.com",
      meta: { size: 1 },
      tags: ["injected"],
    });

    expect(res.status).toBe(200);
    expect(mockItemUpdate).toHaveBeenCalledTimes(1);
    expect(mockItemUpdate.mock.calls[0][0].data).toEqual({
      title: "Renamed",
      titleEditedByUser: true,
    });
  });

  it("rejects an invalid title with 400 and writes nothing", async () => {
    const res = await patch({ title: "   " });

    expect(res.status).toBe(400);
    expect(mockItemUpdate).not.toHaveBeenCalled();
  });

  it("refuses to clear the title of anything but a note", async () => {
    const res = await patch({ title: null });

    expect(res.status).toBe(400);
    expect(mockItemUpdate).not.toHaveBeenCalled();
  });

  it("clears a note's title", async () => {
    mockItemFind.mockResolvedValue({
      id: "item-1",
      userId: "owner",
      kind: "note",
      sourceType: "compose",
      excludeFromPublicRooms: false,
      tags: [],
      userTags: [],
      sharedAt: null,
      title: "Trip ideas",
    });

    const res = await patch({ title: null });

    expect(res.status).toBe(200);
    expect(mockItemUpdate.mock.calls[0][0].data).toEqual({
      title: null,
      titleEditedByUser: true,
    });
  });

  it("re-syncs rooms when excludeFromPublicRooms changes", async () => {
    const res = await patch({ excludeFromPublicRooms: true });

    expect(res.status).toBe(200);
    expect(mockItemUpdate.mock.calls[0][0].data).toEqual({
      excludeFromPublicRooms: true,
    });
    expect(syncCalls()).toHaveLength(1);
  });
});

describe("PATCH /api/v1/items/:id — note embedding", () => {
  const item = (kind: string) => ({
    id: "item-1",
    userId: "owner",
    kind,
    title: "Weekend plans",
    sourceType: kind === "note" ? "compose" : "url",
    excludeFromPublicRooms: false,
    tags: [],
    userTags: [],
    sharedAt: null,
  });
  const embedCalls = () =>
    mockTrigger.mock.calls.filter((c) => c[0] === "embed-note");

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "owner" } } });
    mockItemUpdate.mockResolvedValue({ id: "item-1" });
    mockOpenAiConfigured.mockReturnValue(true);
  });

  it.each([
    ["body", { content: "Pick up a sourdough starter" }],
    ["title", { title: "Weekend errands" }],
    ["manual tags", { userTags: ["baking"] }],
  ])(
    "re-embeds a note when its %s changes, debounced per note",
    async (_, body) => {
      mockItemFind.mockResolvedValue(item("note"));

      expect((await patch(body)).status).toBe(200);
      expect(embedCalls()).toEqual([
        [
          "embed-note",
          { itemId: "item-1", userId: "owner" },
          {
            debounce: expect.objectContaining({ key: "item-1" }),
            concurrencyKey: "item-1",
          },
        ],
      ]);
    },
  );

  it("leaves the vector alone when nothing it's built from changed", async () => {
    mockItemFind.mockResolvedValue(item("note"));

    await patch({ title: "Weekend plans", coverHidden: true });
    expect(embedCalls()).toHaveLength(0);
  });

  it("only embeds notes", async () => {
    mockItemFind.mockResolvedValue(item("article"));

    await patch({ userTags: ["baking"] });
    expect(embedCalls()).toHaveLength(0);
  });

  it("skips cleanly without OpenAI", async () => {
    mockOpenAiConfigured.mockReturnValue(false);
    mockItemFind.mockResolvedValue(item("note"));

    expect((await patch({ content: "Call grandma" })).status).toBe(200);
    expect(embedCalls()).toHaveLength(0);
  });

  it("still saves the note when queueing fails", async () => {
    mockItemFind.mockResolvedValue(item("note"));
    mockTrigger.mockRejectedValueOnce(new Error("trigger down"));

    expect((await patch({ content: "Call grandma" })).status).toBe(200);
    expect(embedCalls()).toHaveLength(1);
    expect(mockNoteUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { content: "Call grandma" } }),
    );
  });
});

// Trigger.dev is optional: a save is written before its room sync is queued, so
// a missing or failing Trigger must not turn it into a 500 the client rolls back
describe("PATCH /api/v1/items/:id — room sync without Trigger.dev", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "owner" } } });
    mockItemUpdate.mockResolvedValue({ id: "item-1" });
    mockItemFind.mockResolvedValue({
      id: "item-1",
      userId: "owner",
      kind: "article",
      sourceType: "url",
      excludeFromPublicRooms: false,
      tags: [],
      userTags: [],
      sharedAt: null,
    });
    mockArticleFind.mockResolvedValue({ readAt: null });
    mockArticleUpsert.mockResolvedValue({
      itemId: "item-1",
      readAt: new Date(),
    });
  });

  it("marks an article read and skips the room sync when Trigger.dev isn't configured", async () => {
    vi.stubEnv("TRIGGER_SECRET_KEY", "");

    const res = await patch({ articleReading: { read: true } });

    expect(res.status).toBe(200);
    expect(mockArticleUpsert).toHaveBeenCalledTimes(1);
    expect(mockTrigger).not.toHaveBeenCalled();
  });

  it.each([
    ["isn't configured", () => vi.stubEnv("TRIGGER_SECRET_KEY", "")],
    ["fails", () => mockTrigger.mockRejectedValueOnce(new Error("down"))],
  ])("swaps a tweet's cover when Trigger.dev %s", async (_, setUp) => {
    setUp();
    mockItemFind.mockResolvedValue({
      id: "item-1",
      userId: "owner",
      kind: "twitter",
      sourceType: "url",
      excludeFromPublicRooms: false,
      tags: [],
      userTags: [],
      sharedAt: null,
    });
    mockTweetFind.mockResolvedValue({ media: [], text: null });
    mockResolveCover.mockReturnValue("tweets/item-1/media-1.jpg");

    const res = await patch({ twitterCoverMediaIndex: 1 });

    expect(res.status).toBe(200);
    expect(mockItemUpdate).toHaveBeenCalledWith({
      where: { id: "item-1" },
      data: { coverFileKey: "tweets/item-1/media-1.jpg" },
    });
  });

  it("still saves when queueing the room sync fails", async () => {
    mockTrigger.mockRejectedValueOnce(new Error("trigger down"));

    const res = await patch({ articleReading: { read: true } });

    expect(res.status).toBe(200);
    expect(mockArticleUpsert).toHaveBeenCalledTimes(1);
    expect(syncCalls()).toHaveLength(1);
  });
});
