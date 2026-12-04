import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flush = vi.hoisted(() => vi.fn());
vi.mock("posthog-node", () => ({
  PostHog: class {
    flush = flush;
  },
}));

describe("flushPostHog", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
    flush.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  /** A fresh module with its client created, as after a captured exception */
  async function loadWithClient() {
    const mod = await import("./posthog-server");
    expect(mod.getPostHogClient()).not.toBeNull();
    return mod;
  }

  it("swallows a failed flush so analytics can't fail a task", async () => {
    flush.mockRejectedValue(new Error("PostHog down"));
    const { flushPostHog } = await loadWithClient();
    await expect(flushPostHog()).resolves.toBeUndefined();
  });

  it("gives up on a flush that never settles", async () => {
    vi.useFakeTimers();
    flush.mockReturnValue(new Promise(() => {}));
    const { flushPostHog } = await loadWithClient();

    let settled = false;
    const pending = flushPostHog().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(settled).toBe(true);
  });
});
