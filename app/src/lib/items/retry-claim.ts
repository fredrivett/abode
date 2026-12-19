import type { ProcessingErrorReason, ProcessingStatus } from "@prisma/client";
import db, { type DbClient } from "@/lib/db";

/**
 * Atomically claim a non-admin retry: flip `itemId` (owned by `userId`) from
 * `failed` to `processing`. Only one concurrent request wins — the conditional
 * UPDATE is re-checked under the row lock, so the loser matches no rows and must
 * NOT trigger the paid pipeline. Returns the claim's `processingStartedAt` stamp
 * (pass it to {@link revertRetryClaim}), or null when this request lost.
 */
export async function claimFailedRetry(
  itemId: string,
  userId: string,
): Promise<Date | null> {
  // Restart the reaper clock for this fresh attempt
  const claimedAt = new Date();
  const { count } = await db.item.updateMany({
    where: { id: itemId, userId, processingStatus: "failed" },
    data: {
      processingStatus: "processing",
      processingError: null,
      processingStartedAt: claimedAt,
    },
  });

  return count > 0 ? claimedAt : null;
}

/**
 * Atomically claim an admin retry of `itemId` from whatever state it was read
 * in — admins may retry a stuck `processing` item, so this doesn't require
 * `failed`. It's a compare-and-set against that read: if the item's status or
 * `processingStartedAt` differs from it now, it matches nothing, so an admin
 * can't force `processing` over a write it never saw. Returns the claim's
 * stamp, or null when the item moved on.
 */
export async function claimAdminRetry({
  client,
  itemId,
  read,
}: {
  client: DbClient;
  itemId: string;
  read: { processingStatus: ProcessingStatus; processingStartedAt: Date };
}): Promise<Date | null> {
  // Strictly after the read stamp, so claiming a `processing` item always
  // changes the compare-and-set key: a concurrent claim from the same read then
  // matches nothing, and each claim's revert guard sees its own stamp
  const claimedAt = new Date(
    Math.max(Date.now(), read.processingStartedAt.getTime() + 1),
  );
  const { count } = await client.item.updateMany({
    where: {
      id: itemId,
      processingStatus: read.processingStatus,
      processingStartedAt: read.processingStartedAt,
    },
    data: {
      processingStatus: "processing",
      processingError: null,
      processingStartedAt: claimedAt,
    },
  });

  return count > 0 ? claimedAt : null;
}

/**
 * Undo a retry claim that won't run (usage guard blocked it or the enqueue
 * threw): restore the status and reaper clock read before the claim, so an
 * already-stuck item stays due for the sweep at its original time. Only applies
 * while the row still holds this claim (`processing` with our `claimedAt`
 * stamp), so a claim someone else made since is never clobbered. Stamps
 * `processingError` only when reverting to `failed`, so it doesn't render as a
 * bare "unknown".
 */
export async function revertRetryClaim({
  client,
  itemId,
  claimedAt,
  restore,
  processingError,
}: {
  client: DbClient;
  itemId: string;
  claimedAt: Date;
  restore: { processingStatus: ProcessingStatus; processingStartedAt: Date };
  processingError?: ProcessingErrorReason;
}): Promise<void> {
  await client.item.updateMany({
    where: {
      id: itemId,
      processingStatus: "processing",
      processingStartedAt: claimedAt,
    },
    data: {
      processingStatus: restore.processingStatus,
      processingStartedAt: restore.processingStartedAt,
      ...(processingError && restore.processingStatus === "failed"
        ? { processingError }
        : {}),
    },
  });
}
