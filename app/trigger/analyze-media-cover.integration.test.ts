/// <reference types="vitest/globals" />

import { resetTestDatabase } from "@app/vitest.setup.db";
import { tasks } from "@trigger.dev/sdk";
import { analyzeImageBytes } from "@/lib/image-analysis/analyze-image-bytes";
import { ProcessingFailure } from "@/lib/items/processing-error";
import { captureServerException } from "@/lib/posthog-server";

// analyze-media-cover against the real database: storage, Trigger.dev and the
// paid vision call are the only fakes.

const storage = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock("@trigger.dev/sdk", () => ({
  task: (config: unknown) => config,
  tasks: { trigger: vi.fn() },
  logger: { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  queue: (config: unknown) => config,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        download: async (key: string) => {
          const bytes = storage.get(key);
          return bytes
            ? { data: new Blob([bytes as BlobPart]), error: null }
            : { data: null, error: new Error(`missing ${key}`) };
        },
      }),
    },
  }),
}));
vi.mock("@/lib/image-analysis/analyze-image-bytes", () => ({
  analyzeImageBytes: vi.fn(),
}));
vi.mock("@/lib/posthog-server", () => ({
  captureServerException: vi.fn(),
  getPostHogClient: () => null,
}));

import { analyzeMediaCoverTask } from "./analyze-media-cover";

type Hooks = {
  run: (payload: object) => Promise<unknown>;
  catchError: (params: { error: unknown }) => unknown;
  onFailure: (params: { payload: object; error: unknown }) => Promise<void>;
};
const hooks = analyzeMediaCoverTask as unknown as Hooks;

// What the vision call throws when the provider's content filter stops it
const blocked = () =>
  new ProcessingFailure("analysis_blocked", "content filter cut it off");

async function statusOf(itemId: string) {
  const { read } = await import("@/lib/db");
  return read.item.findUniqueOrThrow({
    where: { id: itemId },
    select: { processingStatus: true, processingError: true },
  });
}

describe("analyze-media-cover integration", () => {
  beforeEach(async () => {
    await resetTestDatabase();
    storage.clear();
    process.env.SUPABASE_URL = "https://storage.test";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "key";
    vi.mocked(tasks.trigger).mockReset();
    vi.mocked(tasks.trigger).mockResolvedValue({} as never);
    vi.mocked(analyzeImageBytes).mockReset();
    vi.mocked(captureServerException).mockReset();
  });

  async function createTweet(): Promise<{
    itemId: string;
    userId: string;
    fileKey: string;
  }> {
    const { write } = await import("@/lib/db");
    const user = await write.user.create({
      data: {
        id: crypto.randomUUID(),
        email: `cover-${crypto.randomUUID()}@example.com`,
      },
    });
    const fileKey = `${user.id}/${crypto.randomUUID()}.jpg`;
    const item = await write.item.create({
      data: {
        userId: user.id,
        kind: "twitter",
        sourceType: "url",
        sourceUrl: "https://x.com/lanternquotes/status/1901000000000000042",
        title: "Tweet by @lanternquotes",
        coverFileKey: fileKey,
        processingStatus: "processing",
      },
      select: { id: true },
    });
    return { itemId: item.id, userId: user.id, fileKey };
  }

  test("completes a tweet from its text, in one attempt, when its cover analysis is blocked", async () => {
    const { itemId, userId, fileKey } = await createTweet();
    storage.set(fileKey, new Uint8Array([0xff, 0xd8, 0xff]));
    vi.mocked(analyzeImageBytes).mockRejectedValue(blocked());
    const payload = {
      itemId,
      userId,
      fileKey,
      extraSourceText: "A passage worth keeping",
    };

    // The attempt fails, Trigger is told not to retry, then calls onFailure
    const error = await hooks.run(payload).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProcessingFailure);
    expect(hooks.catchError({ error })).toEqual({ skipRetrying: true });
    await hooks.onFailure({ payload, error });

    expect(analyzeImageBytes).toHaveBeenCalledTimes(1);
    expect(tasks.trigger).toHaveBeenCalledTimes(1);
    expect(tasks.trigger).toHaveBeenCalledWith("enrich-item", {
      itemId,
      userId,
      sourceText: "A passage worth keeping",
    });
    // Left for enrich-item to complete, not marked failed
    expect(await statusOf(itemId)).toEqual({
      processingStatus: "processing",
      processingError: null,
    });
    // The blocked analysis is still reported
    expect(captureServerException).toHaveBeenCalledWith(
      error,
      userId,
      expect.objectContaining({ task: "analyze-media-cover", itemId }),
    );
  });

  test("fails a post with no text of its own when its cover analysis is blocked", async () => {
    const { itemId, userId, fileKey } = await createTweet();

    await hooks.onFailure({
      payload: { itemId, userId, fileKey },
      error: blocked(),
    });

    expect(tasks.trigger).not.toHaveBeenCalled();
    expect(await statusOf(itemId)).toEqual({
      processingStatus: "failed",
      processingError: "analysis_blocked",
    });
  });

  test("still fails the item for a failure a later retry could fix", async () => {
    const { itemId, userId, fileKey } = await createTweet();

    await hooks.onFailure({
      payload: {
        itemId,
        userId,
        fileKey,
        extraSourceText: "A passage worth keeping",
      },
      error: new Error("Failed to download cover image"),
    });

    expect(tasks.trigger).not.toHaveBeenCalled();
    expect(await statusOf(itemId)).toEqual({
      processingStatus: "failed",
      processingError: "unknown",
    });
  });

  test("fails the item, retryably, when the text fallback can't be queued", async () => {
    const { itemId, userId, fileKey } = await createTweet();
    vi.mocked(tasks.trigger).mockRejectedValue(new Error("queue unavailable"));

    await hooks.onFailure({
      payload: {
        itemId,
        userId,
        fileKey,
        extraSourceText: "A passage worth keeping",
      },
      error: blocked(),
    });

    // Not analysis_blocked: a Retry reaches the fallback again
    expect(await statusOf(itemId)).toEqual({
      processingStatus: "failed",
      processingError: "unknown",
    });
  });

  test("skips the text fallback for a cover that has since been swapped", async () => {
    const { itemId, userId } = await createTweet();

    await hooks.onFailure({
      payload: {
        itemId,
        userId,
        fileKey: `${userId}/earlier-cover.jpg`,
        extraSourceText: "A passage worth keeping",
      },
      error: blocked(),
    });

    expect(tasks.trigger).not.toHaveBeenCalled();
  });
});
