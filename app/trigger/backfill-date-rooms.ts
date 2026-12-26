/**
 * One-time re-sync of smart rooms with a date filter, whose members were chosen
 * before `@date:` used the date a book was finished. Safe to re-run: a sync only
 * adds and removes what differs.
 *
 * Run once after deploying. Trigger manually from the Trigger.dev dashboard.
 */

import { logger, task } from "@trigger.dev/sdk";
import db from "@/lib/db";
import { captureServerException } from "@/lib/posthog-server";
import { syncRoomItems } from "@/lib/rooms";

export const backfillDateRoomsTask = task({
  id: "backfill-date-rooms",
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 1000,
    maxTimeoutInMs: 30000,
  },
  maxDuration: 1800,
  onFailure: async ({ error }) => {
    captureServerException(error, undefined, { task: "backfill-date-rooms" });
  },
  run: async () => {
    const rooms = await db.room.findMany({
      where: { type: "smart", filters: { array_contains: [{ type: "date" }] } },
      select: { id: true, userId: true },
    });

    let added = 0;
    let removed = 0;
    for (const room of rooms) {
      const result = await syncRoomItems(room.id, room.userId);
      added += result.added;
      removed += result.removed;
    }

    logger.info(
      `Backfill complete: ${rooms.length} rooms, ${added} added, ${removed} removed`,
    );
    return { success: true, rooms: rooms.length, added, removed };
  },
});
