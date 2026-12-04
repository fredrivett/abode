import { beforeEach, describe, expect, it, vi } from "vitest";

const trigger = vi.hoisted(() => vi.fn());
const createKey = vi.hoisted(() => vi.fn());
vi.mock("@trigger.dev/sdk", () => ({
  tasks: { trigger },
  idempotencyKeys: { create: createKey },
}));
const captureServerException = vi.hoisted(() => vi.fn());
vi.mock("../posthog-server", () => ({ captureServerException }));

import {
  alertAdminsOfItemFailure,
  alertWindowKey,
  shouldAlertAdmins,
} from "./failure-alert";

const HOUR = 60 * 60 * 1000;

describe("shouldAlertAdmins", () => {
  it("alerts on failures an admin must fix, not on the source's own refusals", () => {
    expect(shouldAlertAdmins("ai_provider_unavailable")).toBe(true);
    expect(shouldAlertAdmins("unknown")).toBe(true);
    expect(shouldAlertAdmins("stalled")).toBe(true);
    expect(shouldAlertAdmins("source_blocked")).toBe(false);
    expect(shouldAlertAdmins("source_not_found")).toBe(false);
    expect(shouldAlertAdmins("file_unreadable")).toBe(false);
  });
});

describe("alertWindowKey", () => {
  const key = (now: number) => alertWindowKey({ reason: "unknown", now });

  it("is shared within a 6-hour window and changes at its edge", () => {
    expect(key(6 * HOUR)).toBe(key(12 * HOUR - 1));
    expect(key(12 * HOUR - 1)).not.toBe(key(12 * HOUR));
  });

  it("separates reasons, so one outage doesn't silence another", () => {
    expect(alertWindowKey({ reason: "unknown", now: 0 })).not.toBe(
      alertWindowKey({ reason: "stalled", now: 0 }),
    );
  });
});

describe("alertAdminsOfItemFailure", () => {
  beforeEach(() => {
    trigger.mockReset().mockResolvedValue({ id: "run_1" });
    createKey
      .mockReset()
      .mockImplementation(async (k: string) => `hashed:${k}`);
    captureServerException.mockReset();
  });

  it("sends one admin notification under a global, windowed key", async () => {
    await alertAdminsOfItemFailure({
      reason: "ai_provider_unavailable",
      task: "enrich-item",
      itemId: "item-1",
      error: new Error("429 You have no credits remaining"),
    });

    // Global scope: run-scoped keys would dedupe nothing across failing runs
    expect(createKey).toHaveBeenCalledWith(
      expect.stringMatching(/^item-failure-alert:ai_provider_unavailable:\d+$/),
      { scope: "global" },
    );
    expect(trigger).toHaveBeenCalledWith(
      "admin-notification",
      expect.objectContaining({
        type: "item_processing_failed",
        reason: "ai_provider_unavailable",
        itemId: "item-1",
        error: "Error: 429 You have no credits remaining",
      }),
      {
        idempotencyKey: expect.stringMatching(/^hashed:item-failure-alert:/),
        // The key must outlive its whole window, or a later failure re-sends
        idempotencyKeyTTL: "6h",
      },
    );
  });

  it("stays quiet for a reason that isn't an admin's to fix", async () => {
    await alertAdminsOfItemFailure({ reason: "source_blocked", task: "t" });
    expect(trigger).not.toHaveBeenCalled();
  });

  it("never throws when the alert can't be sent", async () => {
    trigger.mockRejectedValue(new Error("Trigger down"));
    await expect(
      alertAdminsOfItemFailure({ reason: "unknown", task: "t" }),
    ).resolves.toBeUndefined();
    expect(captureServerException).toHaveBeenCalled();
  });
});
