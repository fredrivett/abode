/// <reference types="vitest/globals" />

import { resetTestDatabase } from "@app/vitest.setup.db";
import type { ProcessingStatus } from "@prisma/client";
import {
  claimAdminRetry,
  claimFailedRetry,
  revertRetryClaim,
} from "@/lib/items/retry-claim";

describe("retry claim integration", () => {
  beforeEach(async () => {
    await resetTestDatabase();
  });

  const createItem = async (processingStatus: ProcessingStatus) => {
    const { write } = await import("@/lib/db");
    const user = await write.user.create({
      data: {
        id: crypto.randomUUID(),
        email: `retry-${crypto.randomUUID()}@example.com`,
      },
    });
    const item = await write.item.create({
      data: {
        userId: user.id,
        kind: "webpage",
        sourceType: "url",
        sourceUrl: "https://example.com/x",
        processingStatus,
      },
    });
    return { userId: user.id, itemId: item.id };
  };

  const rowOf = async (itemId: string) => {
    const { write } = await import("@/lib/db");
    return write.item.findUniqueOrThrow({
      where: { id: itemId },
      select: {
        processingStatus: true,
        processingStartedAt: true,
        processingError: true,
      },
    });
  };

  // Another request's write landing between ours: a fresh claim with its own stamp
  const claimBySomeoneElse = async (itemId: string) => {
    const { write } = await import("@/lib/db");
    const theirStamp = new Date(Date.now() + 60_000);
    await write.item.update({
      where: { id: itemId },
      data: { processingStatus: "processing", processingStartedAt: theirStamp },
    });
    return theirStamp;
  };

  describe("claimFailedRetry", () => {
    test("claims a failed item, flips it to processing and returns its stamp", async () => {
      const { userId, itemId } = await createItem("failed");
      const claimedAt = await claimFailedRetry(itemId, userId);
      expect(claimedAt).toBeInstanceOf(Date);
      expect(await rowOf(itemId)).toMatchObject({
        processingStatus: "processing",
        processingStartedAt: claimedAt,
      });
    });

    test("does not claim a non-failed item", async () => {
      const { userId, itemId } = await createItem("completed");
      expect(await claimFailedRetry(itemId, userId)).toBeNull();
    });

    test("concurrent retries of a failed item: exactly one wins (race-safe)", async () => {
      const { userId, itemId } = await createItem("failed");
      const results = await Promise.all(
        Array.from({ length: 8 }, () => claimFailedRetry(itemId, userId)),
      );
      expect(results.filter(Boolean).length).toBe(1);
    });

    test("does not claim another user's item", async () => {
      const { itemId } = await createItem("failed");
      expect(await claimFailedRetry(itemId, crypto.randomUUID())).toBeNull();
    });
  });

  describe("claimAdminRetry", () => {
    test("claims a stuck processing item from the state it read", async () => {
      const { write } = await import("@/lib/db");
      const { itemId } = await createItem("processing");
      const read = await rowOf(itemId);
      const claimedAt = await claimAdminRetry({ client: write, itemId, read });
      expect(claimedAt).toBeInstanceOf(Date);
      expect(await rowOf(itemId)).toMatchObject({
        processingStatus: "processing",
        processingStartedAt: claimedAt,
      });
    });

    test("two admin claims from the same read can't both win, even within one millisecond", async () => {
      const { write } = await import("@/lib/db");
      const { itemId } = await createItem("processing");
      const read = await rowOf(itemId);
      // Claim in the same millisecond as the stamp it read: a plain `new Date()`
      // claim would leave the compare-and-set key unchanged
      vi.useFakeTimers({ toFake: ["Date"], now: read.processingStartedAt });
      try {
        const first = await claimAdminRetry({ client: write, itemId, read });
        expect(first?.getTime()).toBeGreaterThan(
          read.processingStartedAt.getTime(),
        );
        expect(
          await claimAdminRetry({ client: write, itemId, read }),
        ).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    test("does not force processing over a write it never saw", async () => {
      const { write } = await import("@/lib/db");
      // Another request's claim is in flight when the admin reads the item...
      const { itemId } = await createItem("failed");
      await claimBySomeoneElse(itemId);
      const read = await rowOf(itemId);
      // ...then that request reverts it to failed before the admin claims
      await write.item.update({
        where: { id: itemId },
        data: { processingStatus: "failed", processingStartedAt: new Date(0) },
      });
      expect(await claimAdminRetry({ client: write, itemId, read })).toBeNull();
      expect((await rowOf(itemId)).processingStatus).toBe("failed");
    });
  });

  describe("revertRetryClaim", () => {
    test("restores the status and reaper clock read before the claim", async () => {
      const { write } = await import("@/lib/db");
      const { userId, itemId } = await createItem("failed");
      const restore = await rowOf(itemId);
      const claimedAt = await claimFailedRetry(itemId, userId);
      if (!claimedAt) throw new Error("claim failed");
      await revertRetryClaim({
        client: write,
        itemId,
        claimedAt,
        restore,
        processingError: "enqueue_failed",
      });
      expect(await rowOf(itemId)).toEqual({
        processingStatus: "failed",
        processingStartedAt: restore.processingStartedAt,
        processingError: "enqueue_failed",
      });
    });

    test("doesn't stamp processingError when reverting to a non-failed status", async () => {
      const { write } = await import("@/lib/db");
      const { itemId } = await createItem("completed");
      const restore = await rowOf(itemId);
      const claimedAt = await claimAdminRetry({
        client: write,
        itemId,
        read: restore,
      });
      if (!claimedAt) throw new Error("claim failed");
      await revertRetryClaim({
        client: write,
        itemId,
        claimedAt,
        restore,
        processingError: "enqueue_failed",
      });
      expect(await rowOf(itemId)).toMatchObject({
        processingStatus: "completed",
        processingError: null,
      });
    });

    test("does not clobber a claim someone else made after ours", async () => {
      const { write } = await import("@/lib/db");
      const { userId, itemId } = await createItem("failed");
      const restore = await rowOf(itemId);
      const ourStamp = await claimFailedRetry(itemId, userId);
      if (!ourStamp) throw new Error("claim failed");
      // e.g. an admin retry takes the item over while our enqueue is failing
      const theirStamp = await claimBySomeoneElse(itemId);
      await revertRetryClaim({
        client: write,
        itemId,
        claimedAt: ourStamp,
        restore,
        processingError: "enqueue_failed",
      });
      // Their claim stands: still processing on their clock, no failure stamped
      expect(await rowOf(itemId)).toEqual({
        processingStatus: "processing",
        processingStartedAt: theirStamp,
        processingError: null,
      });
    });
  });
});
