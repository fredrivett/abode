import { type BookReadingStatus, ItemKind, type Prisma } from "@prisma/client";
import { readingDay, readingDaySql } from "@/lib/items/date-precision";
import { type CursorData, decodeCursor } from "@/lib/pagination";

/**
 * Which date stands for each kind of item: ITEM_DATES. Rooms (Prisma,
 * room-item-order.ts) and filter-only searches (raw SQL, the search route)
 * both order by it, and `@date:` filters by it in search (query-builder.ts)
 * and smart rooms (room-matcher.ts), so an item has the same date everywhere.
 */

/** The item fields ITEM_DATES reads; include them when selecting items to order */
export const itemDateSelect = {
  kind: true,
  createdAt: true,
  bookDetails: { select: { status: true, finishedAt: true } },
  imageDetails: { select: { captureDate: true } },
} satisfies Prisma.ItemSelect;

export type DatedItem = Prisma.ItemGetPayload<{
  select: typeof itemDateSelect;
}>;

/**
 * A date of the item's own to order it by. An item without one is ordered by
 * when it was added.
 */
type ItemDate = {
  /** The date on a fetched item; null exactly when `exists` doesn't match it */
  read: (item: DatedItem) => Date | null | undefined;
  /**
   * Matches items that have the date. Must be false, never null, for the rest:
   * SQL's NOT(null) is null, so the item would be in no query and vanish from
   * the room. Hence `not: null` beside any test of a nullable column.
   */
  exists: Prisma.ItemWhereInput;
  where: (date: Prisma.DateTimeFilter) => Prisma.ItemWhereInput;
  orderBy: Prisma.ItemOrderByWithRelationInput;
  /** The same date in raw SQL, null without one, for a row of `items` */
  sql: string;
  /** The day it stands for, in both forms, when that isn't the stored instant */
  day?: { read: (date: Date) => Date; sql: string };
};

// A re-read keeps its old finished date, hidden, while its status is `reading`
const FINISHED_STATUSES: BookReadingStatus[] = ["read", "dnf"];

const finishedSql = (value: string) =>
  `(SELECT ${value} FROM item_book_details WHERE item_id = items.id AND status IN (${FINISHED_STATUSES.map((status) => `'${status}'`).join(", ")}))`;

const dateFinished: ItemDate = {
  read: ({ bookDetails }) =>
    bookDetails?.status && FINISHED_STATUSES.includes(bookDetails.status)
      ? bookDetails.finishedAt
      : null,
  exists: {
    bookDetails: {
      status: { in: FINISHED_STATUSES, not: null },
      finishedAt: { not: null },
    },
  },
  where: (finishedAt) => ({ bookDetails: { finishedAt } }),
  orderBy: { bookDetails: { finishedAt: "desc" } },
  sql: finishedSql("finished_at"),
  day: { read: readingDay, sql: finishedSql(readingDaySql("finished_at")) },
};

const dateTaken: ItemDate = {
  read: ({ imageDetails }) => imageDetails?.captureDate,
  exists: { imageDetails: { captureDate: { not: null } } },
  where: (captureDate) => ({ imageDetails: { captureDate } }),
  orderBy: { imageDetails: { captureDate: "desc" } },
  sql: "(SELECT capture_date FROM item_image_details WHERE item_id = items.id)",
};

/**
 * The date each kind of item goes by. An own date should be when something
 * happened to the owner, not when its author published it. "added" is when it
 * joined the room, or in search, when it was saved.
 */
export const ITEM_DATES: Record<ItemKind, ItemDate | "added"> = {
  book: dateFinished,
  image: dateTaken,
  // Not the date read: it's private, and a public room's order would hint at it
  article: "added",
  twitter: "added",
  instagram: "added",
  video: "added",
  product: "added",
  note: "added",
  webpage: "added",
  document: "added",
};

function ownDate(item: DatedItem): ItemDate | null {
  const date = item.kind ? ITEM_DATES[item.kind] : "added";
  return date === "added" ? null : date;
}

/** The date an item is ordered by; `added` is when it was added to the list */
export function itemDate(item: DatedItem, added: Date): Date {
  return ownDate(item)?.read(item) ?? added;
}

/** The date `@date:` compares, falling back to when the item was saved */
export function itemFilterDate(item: DatedItem): Date {
  const own = ownDate(item);
  const date = own?.read(item);
  if (!date) return item.createdAt;
  return own?.day?.read(date) ?? date;
}

function itemDateSql(sqlFor: (date: ItemDate) => string): string {
  const cases = Object.values(ItemKind).flatMap((kind) => {
    const date = ITEM_DATES[kind];
    return date === "added" ? [] : [`WHEN '${kind}' THEN ${sqlFor(date)}`];
  });
  return `COALESCE(CASE items.kind ${cases.join(" ")} END, items.created_at)`;
}

/** {@link itemDate} in SQL, for a row of `items`, added when it was saved */
export const ITEM_DATE_SQL = itemDateSql((date) => date.sql);

/** {@link itemFilterDate} in SQL, for a row of `items` */
export const ITEM_FILTER_DATE_SQL = itemDateSql(
  (date) => date.day?.sql ?? date.sql,
);

/**
 * A place in a list ordered by item date; `addedAt` is the date the item is
 * ordered by, and `createdAt` then `id` break ties.
 */
export type ItemDateCursor = CursorData & { createdAt: string };

/**
 * The cursor in an encoded ItemDateCursor, or null when it's malformed. Its
 * dates must read exactly as toISOString wrote them: `Date` accepts others that
 * Postgres rejects, such as 30 February.
 */
export function decodeItemDateCursor(encoded: string): ItemDateCursor | null {
  const cursor = decodeCursor(encoded);
  if (!cursor || !("createdAt" in cursor)) return null;
  const { createdAt } = cursor;
  if (typeof createdAt !== "string") return null;
  if (!isIsoTimestamp(createdAt) || !isIsoTimestamp(cursor.addedAt))
    return null;
  return { ...cursor, createdAt };
}

function isIsoTimestamp(value: string): boolean {
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}
