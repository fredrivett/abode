/**
 * One-time backfill of `sourceUrlKey` for links saved before duplicate-link
 * detection, so a re-save of an older link is spotted too. Safe to re-run: it
 * only touches URL items without a key.
 *
 * Run once after deploying the column. Trigger manually from the Trigger.dev
 * dashboard.
 */

import { logger, task } from "@trigger.dev/sdk";
import db from "@/lib/db";
import { urlDedupeKey } from "@/lib/items/url-dedupe-key";
import { captureServerException } from "@/lib/posthog-server";

const BATCH_SIZE = 500;

export const backfillSourceUrlKeysTask = task({
  id: "backfill-source-url-keys",
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 1000,
    maxTimeoutInMs: 30000,
  },
  maxDuration: 1800,
  onFailure: async ({ error }) => {
    captureServerException(error, undefined, {
      task: "backfill-source-url-keys",
    });
  },
  run: async () => {
    let updated = 0;
    let unkeyable = 0;
    // Paged by id, so a link with no key (not http(s)) isn't fetched again
    let cursor: string | undefined;

    for (;;) {
      const items = await db.item.findMany({
        where: {
          sourceType: "url",
          sourceUrl: { not: null },
          sourceUrlKey: null,
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        orderBy: { id: "asc" },
        take: BATCH_SIZE,
        select: { id: true, sourceUrl: true },
      });
      if (items.length === 0) break;
      cursor = items[items.length - 1].id;

      for (const item of items) {
        const sourceUrlKey = item.sourceUrl
          ? urlDedupeKey(item.sourceUrl)
          : null;
        if (!sourceUrlKey) {
          unkeyable++;
          continue;
        }
        await db.item.update({
          where: { id: item.id },
          data: { sourceUrlKey },
        });
        updated++;
      }
      logger.info(`Progress: ${updated} updated, ${unkeyable} unkeyable`);
    }

    logger.info(
      `Backfill complete: ${updated} updated, ${unkeyable} unkeyable`,
    );
    return { success: true, updated, unkeyable };
  },
});
