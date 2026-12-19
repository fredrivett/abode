import { describe, expect, it, vi } from "vitest";

// Importing init.ts registers the global hook as a side effect; stub the SDK so
// the module loads without a Trigger runtime, and capture the registered hook.
const onStartAttempt = vi.hoisted(() => vi.fn());
const tagsAdd = vi.hoisted(() => vi.fn());
const middleware = vi.hoisted(() => vi.fn());
vi.mock("@trigger.dev/sdk", () => ({
  tasks: { onStartAttempt, middleware },
  tags: { add: tagsAdd },
}));
const captureServerException = vi.hoisted(() => vi.fn());
const flushPostHog = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/posthog-server", () => ({
  captureServerException,
  flushPostHog,
}));

import { itemRunTagsForPayload } from "./init";

type Hook = (params: { payload: unknown }) => Promise<void>;
const registeredHook = onStartAttempt.mock.calls[0][0] as Hook;
type Middleware = (params: { next: () => Promise<void> }) => Promise<void>;
const flushMiddleware = middleware.mock.calls[0][1] as Middleware;

describe("itemRunTagsForPayload", () => {
  it("tags item + user for an item-processing payload", () => {
    expect(
      itemRunTagsForPayload({ itemId: "i1", userId: "u1", fileKey: "x" }),
    ).toEqual(["item_i1", "user_u1"]);
  });

  it("returns [] for payloads that don't identify an item", () => {
    expect(itemRunTagsForPayload({ foo: "bar" })).toEqual([]);
    expect(itemRunTagsForPayload(null)).toEqual([]);
    expect(itemRunTagsForPayload(undefined)).toEqual([]);
    // partial payloads (missing userId) are not enough to tag
    expect(itemRunTagsForPayload({ itemId: "i1" })).toEqual([]);
    expect(itemRunTagsForPayload({ itemId: 1, userId: "u1" })).toEqual([]);
  });
});

describe("onStartAttempt tagging hook", () => {
  it("adds the item tags for an item payload", async () => {
    tagsAdd.mockReset().mockResolvedValue(undefined);
    await registeredHook({ payload: { itemId: "i1", userId: "u1" } });
    expect(tagsAdd).toHaveBeenCalledWith(["item_i1", "user_u1"]);
  });

  it("skips the API for a non-item payload", async () => {
    tagsAdd.mockReset();
    await registeredHook({ payload: { foo: "bar" } });
    expect(tagsAdd).not.toHaveBeenCalled();
  });

  it("swallows a tags.add failure so the run still starts (best-effort)", async () => {
    tagsAdd.mockReset().mockRejectedValue(new Error("tag API down"));
    captureServerException.mockReset();
    await expect(
      registeredHook({ payload: { itemId: "i1", userId: "u1" } }),
    ).resolves.toBeUndefined();
    expect(captureServerException).toHaveBeenCalled();
  });
});

describe("posthog-flush middleware", () => {
  it("flushes only once the attempt (run + onFailure) has finished", async () => {
    flushPostHog.mockReset().mockResolvedValue(undefined);
    let finishAttempt = () => {};
    const attempt = flushMiddleware({
      next: () => new Promise<void>((resolve) => (finishAttempt = resolve)),
    });
    await Promise.resolve();
    expect(flushPostHog).not.toHaveBeenCalled();
    finishAttempt();
    await attempt;
    expect(flushPostHog).toHaveBeenCalledTimes(1);
  });

  it("still flushes when the attempt throws, and rethrows its error", async () => {
    flushPostHog.mockReset().mockResolvedValue(undefined);
    const error = new Error("run failed");
    await expect(
      flushMiddleware({ next: () => Promise.reject(error) }),
    ).rejects.toBe(error);
    expect(flushPostHog).toHaveBeenCalledTimes(1);
  });
});
