import type { ProcessingErrorReason } from "@prisma/client";
import { idempotencyKeys, tasks } from "@trigger.dev/sdk";
import type { adminNotificationTask } from "../../../trigger/admin-notification";
import { captureServerException } from "../posthog-server";

/**
 * Reasons an admin has to look at: never the source's fault (a paywall, a dead
 * link), and not fixed by the user retrying. A provider outage needs an account
 * fixed; `unknown` and `stalled` are bugs or infrastructure until shown otherwise.
 */
const ALERT_REASONS: ReadonlySet<ProcessingErrorReason> = new Set([
  "ai_provider_unavailable",
  "unknown",
  "stalled",
]);

/** At most one email per reason per window, however many items fail */
const ALERT_WINDOW_HOURS = 6;
const ALERT_WINDOW_MS = ALERT_WINDOW_HOURS * 60 * 60 * 1000;

// Enough for the cause (and a provider's own explanation), short of a stack dump
const MAX_ERROR_LENGTH = 500;

export function shouldAlertAdmins(reason: ProcessingErrorReason): boolean {
  return ALERT_REASONS.has(reason);
}

/** The dedupe key: the same for every failure of `reason` in one window */
export function alertWindowKey({
  reason,
  now,
}: {
  reason: ProcessingErrorReason;
  now: number;
}): string {
  return `item-failure-alert:${reason}:${Math.floor(now / ALERT_WINDOW_MS)}`;
}

function summarize(error: unknown): string | undefined {
  if (error === undefined) return undefined;
  const text =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.slice(0, MAX_ERROR_LENGTH);
}

/**
 * Email the admins that items are failing for `reason`, once per reason per
 * window: the first failure sends, the rest of the window is deduped by
 * Trigger's global idempotency key. Never throws: the alert is best-effort and
 * must not fail the work that reported it.
 */
export async function alertAdminsOfItemFailure({
  reason,
  task,
  itemId,
  count,
  error,
}: {
  reason: ProcessingErrorReason;
  task: string;
  itemId?: string;
  /** Items affected, when known (the reaper marks a batch at once) */
  count?: number;
  error?: unknown;
}): Promise<void> {
  if (!shouldAlertAdmins(reason)) return;
  try {
    const idempotencyKey = await idempotencyKeys.create(
      alertWindowKey({ reason, now: Date.now() }),
      { scope: "global" },
    );
    await tasks.trigger<typeof adminNotificationTask>(
      "admin-notification",
      {
        type: "item_processing_failed",
        reason,
        task,
        itemId,
        count,
        error: summarize(error),
        windowHours: ALERT_WINDOW_HOURS,
      },
      { idempotencyKey, idempotencyKeyTTL: `${ALERT_WINDOW_HOURS}h` },
    );
  } catch (alertError) {
    captureServerException(alertError, undefined, {
      stage: "item-failure-alert",
      reason,
    });
  }
}
