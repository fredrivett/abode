import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@trigger.dev/sdk", () => ({
  task: (config: unknown) => config,
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
const getAllAdminEmails = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/admin/auth", () => ({ getAllAdminEmails }));
const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/email", () => ({ sendEmail }));

import { adminNotificationTask } from "./admin-notification";

const run = (
  adminNotificationTask as unknown as {
    run: (payload: unknown) => Promise<unknown>;
  }
).run;
const payload = {
  type: "item_processing_failed",
  reason: "unknown",
  task: "classify-url",
  windowHours: 6,
};

describe("adminNotificationTask", () => {
  beforeEach(() => {
    getAllAdminEmails
      .mockReset()
      .mockResolvedValue(["a@example.com", "b@example.com"]);
    sendEmail.mockReset();
  });

  it("throws when no admin got the email, so Trigger retries delivery", async () => {
    sendEmail.mockResolvedValue({ success: false });
    await expect(run(payload)).rejects.toThrow(
      /No admin notification delivered/,
    );
  });

  it("succeeds when at least one admin got it", async () => {
    sendEmail
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: true });
    await expect(run(payload)).resolves.toMatchObject({
      success: true,
      emailsSent: 1,
    });
  });

  it("skips quietly when there are no admins to email", async () => {
    getAllAdminEmails.mockResolvedValue([]);
    await expect(run(payload)).resolves.toMatchObject({ emailsSent: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
