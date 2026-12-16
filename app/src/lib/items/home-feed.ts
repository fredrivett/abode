import type { ItemKind, Prisma } from "@prisma/client";
import db from "@/lib/db";

/**
 * The home grid's item filter: leaves out the kinds the user hid from home.
 * Mirrors search's `-@type:<kind>`, so an item with no kind yet (still
 * processing) stays visible.
 */
export function homeFeedWhere(hiddenKinds: ItemKind[]): Prisma.ItemWhereInput {
  if (hiddenKinds.length === 0) return {};
  return { OR: [{ kind: null }, { kind: { notIn: hiddenKinds } }] };
}

/** The kinds the user hid from their home grid */
export async function getHomeHiddenKinds(userId: string): Promise<ItemKind[]> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { homeHiddenKinds: true },
  });
  return user?.homeHiddenKinds ?? [];
}
