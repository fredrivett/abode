import { ItemKind, type Prisma } from "@prisma/client";
import {
  type DatedItem,
  ITEM_DATES,
  type ItemDateCursor,
  itemDate,
} from "@/lib/items/item-date";

/**
 * Room order: newest first, by the date ITEM_DATES gives each kind of item, or
 * when the item joined the room. Ties go to the item saved last: filling a
 * smart room from the library gives every item in it the same joined date.
 * Every listing of a room's items goes through this file, so the page, its
 * "Load more" and the previews can't disagree.
 *
 * Prisma can't order by "this column, else that one", so items are queried
 * once per kind of date (roomItemOrderQueries) and merged (mergeRoomItems).
 */

type OrderedRoomItem = { id: string; addedAt: Date; item: DatedItem };

/** Each kind's own date, with the filter for items of that kind that have it */
const ownDates = Object.values(ItemKind).flatMap((kind) => {
  const date = ITEM_DATES[kind];
  if (date === "added") return [];
  const hasDate: Prisma.RoomItemWhereInput = {
    item: { kind: { equals: kind, not: null }, ...date.exists },
  };
  return [{ ...date, hasDate }];
});

const roomItemDate = ({ addedAt, item }: OrderedRoomItem) =>
  itemDate(item, addedAt);

/** Cursor for the last row of a page of room items, for encodeCursor. */
export function roomItemCursor(roomItem: OrderedRoomItem): ItemDateCursor {
  return {
    addedAt: roomItemDate(roomItem).toISOString(),
    createdAt: roomItem.item.createdAt.toISOString(),
    id: roomItem.id,
  };
}

/**
 * The queries that together cover `where` in room order, starting after
 * `cursor`. Give each the same `take`, then combine them with mergeRoomItems.
 */
export function roomItemOrderQueries({
  where,
  cursor,
}: {
  where: Prisma.RoomItemWhereInput;
  cursor?: ItemDateCursor | null;
}) {
  const after = (
    dateIs: (date: Prisma.DateTimeFilter) => Prisma.RoomItemWhereInput,
  ): Prisma.RoomItemWhereInput => {
    if (!cursor) return {};
    const date = new Date(cursor.addedAt);
    const createdAt = new Date(cursor.createdAt);
    return {
      OR: [
        dateIs({ lt: date }),
        {
          AND: [
            dateIs({ equals: date }),
            {
              OR: [
                { item: { createdAt: { lt: createdAt } } },
                { item: { createdAt }, id: { lt: cursor.id } },
              ],
            },
          ],
        },
      ],
    };
  };

  const lastSavedFirst = [
    { item: { createdAt: "desc" } },
    { id: "desc" },
  ] satisfies Prisma.RoomItemOrderByWithRelationInput[];

  return [
    ...ownDates.map((date) => ({
      where: {
        AND: [
          where,
          date.hasDate,
          after((filter) => ({ item: date.where(filter) })),
        ],
      },
      orderBy: [{ item: date.orderBy }, ...lastSavedFirst],
    })),
    {
      where: {
        AND: [
          where,
          ...ownDates.map(({ hasDate }) => ({ NOT: hasDate })),
          after((addedAt) => ({ addedAt })),
        ],
      },
      orderBy: [{ addedAt: "desc" }, ...lastSavedFirst],
    },
  ] satisfies Prisma.RoomItemFindManyArgs[];
}

/** The first `take` of all the roomItemOrderQueries' results, in room order. */
export function mergeRoomItems<T extends OrderedRoomItem>(
  results: T[][],
  take: number,
): T[] {
  return results
    .flat()
    .sort(
      (a, b) =>
        roomItemDate(b).getTime() - roomItemDate(a).getTime() ||
        b.item.createdAt.getTime() - a.item.createdAt.getTime() ||
        (a.id < b.id ? 1 : -1),
    )
    .slice(0, take);
}

/** Up to `take` room items in room order, fetched with the caller's `find`. */
export async function listRoomItems<T extends OrderedRoomItem>({
  find,
  where,
  cursor,
  take,
}: {
  find: (
    args: Pick<Prisma.RoomItemFindManyArgs, "where" | "orderBy" | "take">,
  ) => Promise<T[]>;
  where: Prisma.RoomItemWhereInput;
  cursor?: ItemDateCursor | null;
  take: number;
}): Promise<T[]> {
  const results = await Promise.all(
    roomItemOrderQueries({ where, cursor }).map((query) =>
      find({ ...query, take }),
    ),
  );
  return mergeRoomItems(results, take);
}
