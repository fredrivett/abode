import type { ProcessingStatus } from "@prisma/client";
import db from "@/lib/db";
import { startOfUtcDay } from "@/lib/usage-limits";

/**
 * Atomically claim a reassignment of `itemId` (owned by `userId`): flip it to
 * `processing` and stamp today. The claim only matches an item that isn't
 * already `processing` or `deferred`, so at most one reassign is ever in flight
 * per item — two concurrent requests can't both win (the loser matches no rows),
 * so a losing request's revert can't clobber the winner's claim. A `deferred`
 * item is excluded too: it has parked background work the daily sweep still owns,
 * so reassign must not hijack it (which would race the sweep and drop the parked
 * enrichment). Non-admins also get one claim per item per UTC day; admins skip
 * that daily gate but not the single-in-flight one.
 *
 * The claim is also a compare-and-set on `expectedStatus`, the status the caller
 * read and will restore on rollback: if another request moved the item since
 * (e.g. a retry that ran to completion), the claim loses rather than letting the
 * rollback write back a stale status.
 *
 * Returns the claim's `processingStartedAt` stamp, or null when this request
 * didn't claim it; callers must not trigger the paid pipeline (or count usage)
 * on null, and roll back only while the item still carries that stamp.
 */
export async function claimDailyReassign({
  itemId,
  userId,
  isAdmin,
  expectedStatus,
}: {
  itemId: string;
  userId: string;
  isAdmin: boolean;
  expectedStatus: ProcessingStatus;
}): Promise<Date | null> {
  const claimedAt = new Date();
  const processingStatus = {
    equals: expectedStatus,
    notIn: ["processing", "deferred"] satisfies ProcessingStatus[],
  };
  const { count } = await db.item.updateMany({
    where: isAdmin
      ? { id: itemId, userId, processingStatus }
      : {
          id: itemId,
          userId,
          processingStatus,
          OR: [
            { lastReassignedAt: null },
            { lastReassignedAt: { lt: startOfUtcDay() } },
          ],
        },
    data: {
      processingStatus: "processing",
      lastReassignedAt: claimedAt,
      // Restart the reaper clock for this fresh attempt
      processingStartedAt: claimedAt,
    },
  });

  return count > 0 ? claimedAt : null;
}
