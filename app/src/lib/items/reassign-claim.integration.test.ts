/// <reference types="vitest/globals" />

import { resetTestDatabase } from "@app/vitest.setup.db";
import type { ProcessingStatus } from "@prisma/client";
import { claimDailyReassign } from "@/lib/items/reassign-claim";

describe("claimDailyReassign integration", () => {
  beforeEach(async () => {
    await resetTestDatabase();
  });

  const createItem = async (
    lastReassignedAt: Date | null = null,
    processingStatus: ProcessingStatus = "completed",
  ) => {
    const { write } = await import("@/lib/db");
    const user = await write.user.create({
      data: {
        id: crypto.randomUUID(),
        email: `reassign-${crypto.randomUUID()}@example.com`,
      },
    });
    const item = await write.item.create({
      data: {
        userId: user.id,
        kind: "webpage",
        sourceType: "url",
        sourceUrl: "https://example.com/x",
        processingStatus,
        lastReassignedAt,
      },
    });
    return { userId: user.id, itemId: item.id };
  };

  const processingStatusOf = async (itemId: string) => {
    const { read } = await import("@/lib/db");
    const rows = await read.$queryRaw<
      { processing_status: ProcessingStatus }[]
    >`
      SELECT processing_status FROM items WHERE id = ${itemId}::uuid
    `;
    return rows[0]?.processing_status ?? null;
  };

  // Claims as the route does: expecting the status it just read
  const claim = async (args: {
    itemId: string;
    userId: string;
    isAdmin: boolean;
  }) =>
    (await claimDailyReassign({
      ...args,
      expectedStatus: (await processingStatusOf(args.itemId)) ?? "completed",
    })) !== null;

  test("a fresh claim wins and marks the item processing", async () => {
    const { userId, itemId } = await createItem(null);
    expect(await claim({ itemId, userId, isAdmin: false })).toBe(true);
    expect(await processingStatusOf(itemId)).toBe("processing");
  });

  test("a non-admin's second same-day claim loses", async () => {
    // Settled again after today's first reassign, so only the daily gate applies
    const { userId, itemId } = await createItem(new Date());
    expect(await claim({ itemId, userId, isAdmin: false })).toBe(false);
  });

  test("returns the processingStartedAt stamp it wrote", async () => {
    const { userId, itemId } = await createItem(null);
    const claimedAt = await claimDailyReassign({
      itemId,
      userId,
      isAdmin: false,
      expectedStatus: "completed",
    });
    const { read } = await import("@/lib/db");
    const row = await read.item.findUnique({
      where: { id: itemId },
      select: { processingStartedAt: true },
    });
    expect(claimedAt).not.toBeNull();
    expect(row?.processingStartedAt.getTime()).toBe(claimedAt?.getTime());
  });

  test("loses when the item changed since the caller read it", async () => {
    // The caller read `failed`, then a retry ran to completion before the claim:
    // claiming would let the rollback write `failed` over the finished item
    const { userId, itemId } = await createItem(null, "completed");
    for (const isAdmin of [false, true]) {
      expect(
        await claimDailyReassign({
          itemId,
          userId,
          isAdmin,
          expectedStatus: "failed",
        }),
      ).toBeNull();
    }
    expect(await processingStatusOf(itemId)).toBe("completed");
  });

  test("concurrent non-admin claims: exactly one wins (race-safe)", async () => {
    const { userId, itemId } = await createItem(null);
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        claim({ itemId, userId, isAdmin: false }),
      ),
    );
    expect(results.filter(Boolean).length).toBe(1);
  });

  test("a claim from a previous UTC day is allowed again", async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const { userId, itemId } = await createItem(twoDaysAgo);
    expect(await claim({ itemId, userId, isAdmin: false })).toBe(true);
  });

  test("admins are exempt from the per-day cap", async () => {
    const { userId, itemId } = await createItem(new Date());
    expect(await claim({ itemId, userId, isAdmin: true })).toBe(true);
  });

  test("a non-admin can't claim another user's item", async () => {
    const { itemId } = await createItem(null);
    expect(
      await claim({ itemId, userId: crypto.randomUUID(), isAdmin: false }),
    ).toBe(false);
  });

  test("does not claim an item that is already processing", async () => {
    const { userId, itemId } = await createItem(null, "processing");
    expect(await claim({ itemId, userId, isAdmin: false })).toBe(false);
    expect(await claim({ itemId, userId, isAdmin: true })).toBe(false);
  });

  test("does not claim a deferred item (parked background work the sweep owns)", async () => {
    const { userId, itemId } = await createItem(null, "deferred");
    // Neither a non-admin nor an admin may hijack it — reassign would race the
    // daily sweep and drop the parked enrichment.
    expect(await claim({ itemId, userId, isAdmin: false })).toBe(false);
    expect(await claim({ itemId, userId, isAdmin: true })).toBe(false);
    expect(await processingStatusOf(itemId)).toBe("deferred");
  });

  test("concurrent admin claims: exactly one wins (single in flight)", async () => {
    const { userId, itemId } = await createItem(new Date());
    const results = await Promise.all(
      Array.from({ length: 8 }, () => claim({ itemId, userId, isAdmin: true })),
    );
    expect(results.filter(Boolean).length).toBe(1);
  });
});
