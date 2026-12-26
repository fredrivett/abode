/**
 * One-time re-sync of smart rooms with a date filter, whose members were chosen
 * before `@date:` used the date a book was finished. Queues one sync per room,
 * so each retries and reports on its own. Safe to re-run: a sync only adds and
 * removes what differs.
 *
 * Run once after deploying. Trigger manually from the Trigger.dev dashboard.
 */

import { logger, task } from "@trigger.dev/sdk";
import db from "@/lib/db";
import { chunk } from "@/lib/pagination";
import { captureServerException } from "@/lib/posthog-server";
import { syncRoomItemsTask } from "./sync-room-items";

const BATCH_SIZE = 500;

export const backfillDateRoomsTask = task({
  id: "backfill-date-rooms",
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 1000,
    maxTimeoutInMs: 30000,
  },
  maxDuration: 300,
  onFailure: async ({ error }) => {
    captureServerException(error, undefined, { task: "backfill-date-rooms" });
  },
  run: async () => {
    const rooms = await db.room.findMany({
      where: { type: "smart", filters: { array_contains: [{ type: "date" }] } },
      select: { id: true, userId: true },
    });

    for (const batch of chunk(rooms, BATCH_SIZE)) {
      await syncRoomItemsTask.batchTrigger(
        batch.map(({ id, userId }) => ({ payload: { roomId: id, userId } })),
      );
    }

    logger.info(`Queued a sync for ${rooms.length} rooms`);
    return { success: true, rooms: rooms.length };
  },
});
