import { tasks } from "@trigger.dev/sdk";
import { type NextRequest, NextResponse } from "next/server";
import { logActivity } from "@/lib/activity";
import type { Principal } from "@/lib/auth/authenticate-request";
import db from "@/lib/db";
import { authedRoute } from "@/lib/http/authed-route";
import { zodErrorResponse } from "@/lib/http/zod-error";
import { computeArticleReadingUpdate } from "@/lib/items/article-reading-status";
import { isReadingDateRangeInverted } from "@/lib/items/book-reading-status";
import { deleteOwnedItem } from "@/lib/items/delete-item";
import { enqueueNoteEmbedding } from "@/lib/items/note-embedding";
import { itemSelect, transformItem } from "@/lib/items/query";
import { createLogger } from "@/lib/logger.server";
import { markMilestoneComplete } from "@/lib/milestones";
import {
  shouldCompleteAddFirstTag,
  shouldCompleteSeeAiAnalysis,
} from "@/lib/milestones/conditions";
import { captureServerException } from "@/lib/posthog-server";
import { createClient } from "@/lib/supabase/server";
import { enqueueAfterSave } from "@/lib/trigger/enqueue-after-save";
import { resolveTweetCoverFileKey } from "@/lib/twitter/cover";
import type { TwitterMedia } from "@/lib/types/item";
import type { analyzeMediaCoverTask } from "../../../../../../trigger/analyze-media-cover";
import type { syncItemToRoomsTask } from "../../../../../../trigger/sync-item-to-rooms";
import { itemPatchSchema } from "./schema";

const log = createLogger("api/v1/items/[id]");

async function handleGET(
  _request: NextRequest,
  {
    params,
    principal,
  }: { params: Promise<{ id: string }> } & { principal: Principal },
) {
  try {
    const { id } = await params;
    const { user } = principal;

    const item = await db.item.findUnique({
      where: {
        id,
        userId: user.id, // Ensure user can only access their own items
      },
      select: itemSelect,
    });

    if (!item) {
      return NextResponse.json({ message: "Item not found" }, { status: 404 });
    }

    // Log activity (fire-and-forget)
    void logActivity(user.id, "item_view", { itemId: id });

    // Mark milestone for seeing AI analysis
    const shouldMarkSeeAiAnalysis = shouldCompleteSeeAiAnalysis(
      item.processingStatus,
    );
    log.info(
      {
        userId: user.id,
        itemId: id,
        processingStatus: item.processingStatus,
        shouldMarkSeeAiAnalysis,
      },
      "Checking see_ai_analysis milestone condition",
    );
    if (shouldMarkSeeAiAnalysis) {
      void markMilestoneComplete(user.id, "see_ai_analysis");
    }

    return NextResponse.json(transformItem(item));
  } catch (error) {
    log.error({ error }, "Item fetch error");
    captureServerException(error, undefined, {
      route: "GET /api/v1/items/[id]",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

async function handlePATCH(
  request: NextRequest,
  {
    params,
    principal,
  }: { params: Promise<{ id: string }> } & { principal: Principal },
) {
  try {
    const { id } = await params;
    const { user } = principal;

    const body = await request.json();
    const parsed = itemPatchSchema.safeParse(body);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }
    const {
      title,
      excludeFromPublicRooms,
      notes,
      shared,
      sharedHighlights,
      coverHidden,
      content,
      twitterCoverMediaIndex,
      productCoverImageIndex,
      userTags,
      bookReading,
      articleReading,
    } = parsed.data;

    // Check if item exists and belongs to user
    const existingItem = await db.item.findUnique({
      where: {
        id,
        userId: user.id,
      },
    });

    if (!existingItem) {
      return NextResponse.json({ message: "Item not found" }, { status: 404 });
    }

    // Reading fields only apply to books — reject rather than silently create a
    // stray ItemBookDetails row for another kind (per-kind detail invariant).
    if (bookReading !== undefined && existingItem.kind !== "book") {
      return NextResponse.json(
        { message: "Reading status can only be set on books" },
        { status: 400 },
      );
    }

    // A note can be untitled (its card and name fall back to the body); every
    // other kind keeps a title
    if (title === null && existingItem.kind !== "note") {
      return NextResponse.json(
        { message: "Only a note's title can be cleared" },
        { status: 400 },
      );
    }

    // Article read state only applies to articles — reject rather than silently
    // create a stray ItemArticleDetails row for another kind.
    if (articleReading !== undefined && existingItem.kind !== "article") {
      return NextResponse.json(
        { message: "Read status can only be set on articles" },
        { status: 400 },
      );
    }

    // Track if filter-relevant fields changed for room sync. Compare tag arrays
    // by value since array equality check would always fail
    const userTagsChanged =
      userTags !== undefined &&
      JSON.stringify(userTags.slice().sort()) !==
        JSON.stringify(existingItem.userTags.slice().sort());

    // A book's status drives `@status:` and its finished date `@date:`, which
    // decide smart-room (incl. auto book shelf) membership — so they must re-sync
    // too. Presence of the field is enough; a same-value write just re-runs an
    // idempotent sync.
    const bookFiltersChanged =
      bookReading?.status !== undefined ||
      bookReading?.finishedAt !== undefined;
    const articleReadChanged =
      articleReading !== undefined && articleReading.read !== undefined;

    // `kind` is intentionally not updatable here: changing an item's kind
    // requires re-running enrichment and pruning stale detail rows, which the
    // dedicated reassign endpoint (POST /api/v1/items/[id]/reassign) handles.
    const filterRelevantFieldsChanged =
      (excludeFromPublicRooms !== undefined &&
        excludeFromPublicRooms !== existingItem.excludeFromPublicRooms) ||
      userTagsChanged ||
      bookFiltersChanged ||
      articleReadChanged;

    const updatedItem = await db.item.update({
      where: { id },
      data: {
        ...(excludeFromPublicRooms !== undefined && { excludeFromPublicRooms }),
        ...(userTags !== undefined && { userTags }),
        // Mark the title as user-owned so re-analysis won't overwrite it
        ...(title !== undefined && { title, titleEditedByUser: true }),
        ...(notes !== undefined && { notes }),
        // `shared` toggles direct-link sharing. Preserve the original
        // sharedAt while it stays shared; clear it on un-share.
        ...(shared !== undefined && {
          sharedAt: shared ? (existingItem.sharedAt ?? new Date()) : null,
        }),
        ...(sharedHighlights !== undefined && { sharedHighlights }),
        // Presentational only — no room re-sync needed
        ...(coverHidden !== undefined && { coverHidden }),
      },
      select: itemSelect,
    });

    // Update note body content if provided (upsert so older notes still gain a row)
    if (content !== undefined) {
      await db.itemNoteDetails.upsert({
        where: { itemId: id },
        create: { itemId: id, content },
        update: { content },
      });
    }

    // A note's semantic-search vector is built from its title, body and tags
    if (
      existingItem.kind === "note" &&
      (content !== undefined ||
        (title !== undefined && title !== existingItem.title) ||
        userTagsChanged)
    ) {
      await enqueueNoteEmbedding({ itemId: id, userId: user.id });
    }

    // Update twitter cover media index, re-point coverFileKey to the selected
    // image, and (re)analyse it so search + similar-images follow the chosen
    // cover (analyze-media-cover re-mirrors from cache if already analysed).
    // Without Trigger.dev the cover still swaps; search keeps the old analysis.
    if (twitterCoverMediaIndex !== undefined) {
      await db.itemTwitterDetails.updateMany({
        where: { itemId: id },
        data: { coverMediaIndex: twitterCoverMediaIndex },
      });
      // updatedItem was read before this update, so reflect the new index
      if (updatedItem.twitterDetails) {
        updatedItem.twitterDetails.coverMediaIndex = twitterCoverMediaIndex;
      }

      const details = await db.itemTwitterDetails.findFirst({
        where: { itemId: id },
        select: { media: true, text: true },
      });
      const media = details?.media as TwitterMedia[] | null;
      const newCoverFileKey = resolveTweetCoverFileKey(
        media,
        twitterCoverMediaIndex,
      );

      if (newCoverFileKey) {
        await db.item.update({
          where: { id },
          data: { coverFileKey: newCoverFileKey },
        });
        // Reflect the swap in the response — updatedItem was read before this
        // second update, so it still holds the pre-swap coverFileKey
        updatedItem.coverFileKey = newCoverFileKey;
        await enqueueAfterSave(
          () =>
            tasks.trigger<typeof analyzeMediaCoverTask>("analyze-media-cover", {
              itemId: id,
              userId: user.id,
              fileKey: newCoverFileKey,
              extraSourceText: details?.text ?? undefined,
            }),
          { task: "analyze-media-cover", itemId: id, userId: user.id },
        );
      }
    }

    // Update product cover image index and sync coverFileKey
    if (productCoverImageIndex !== undefined) {
      const productDetails = await db.itemProductDetails.findFirst({
        where: { itemId: id },
        select: { images: true },
      });

      await db.itemProductDetails.updateMany({
        where: { itemId: id },
        data: { coverImageIndex: productCoverImageIndex },
      });
      // updatedItem was read before this update, so reflect the new index
      if (updatedItem.productDetails) {
        updatedItem.productDetails.coverImageIndex = productCoverImageIndex;
      }

      if (productDetails?.images && productCoverImageIndex !== null) {
        const images = productDetails.images as Array<{ fileKey?: string }>;
        const selectedImage = images[productCoverImageIndex];
        if (selectedImage?.fileKey) {
          await db.item.update({
            where: { id },
            data: { coverFileKey: selectedImage.fileKey },
          });
          // Reflect the swap in the response (read before this second update)
          updatedItem.coverFileKey = selectedImage.fileKey;
        }
      }
    }

    // Update per-user book reading state. progressUpdatedAt is stamped whenever
    // progressValue changes (and cleared when progress is cleared) so a "last
    // read" signal stays accurate; started/finished dates are never
    // auto-stamped here — the client sends explicit dates.
    if (bookReading !== undefined) {
      // A single-field date edit can still invert the pair when combined with
      // the already-stored counterpart — something the request-body Zod refine
      // can't see. Merge with stored dates and reject an inverted result.
      if (
        bookReading.startedAt !== undefined ||
        bookReading.finishedAt !== undefined
      ) {
        const stored = await db.itemBookDetails.findUnique({
          where: { itemId: id },
          select: {
            startedAt: true,
            finishedAt: true,
            finishedAtPrecision: true,
          },
        });
        const startedAt =
          bookReading.startedAt !== undefined
            ? bookReading.startedAt
            : (stored?.startedAt ?? null);
        const finishedAt =
          bookReading.finishedAt !== undefined
            ? bookReading.finishedAt
            : (stored?.finishedAt ?? null);
        const finishedAtPrecision =
          bookReading.finishedAt !== undefined
            ? (bookReading.finishedAtPrecision ?? "day")
            : (stored?.finishedAtPrecision ?? "day");
        if (
          isReadingDateRangeInverted(startedAt, finishedAt, finishedAtPrecision)
        ) {
          return NextResponse.json(
            { message: "Finished date cannot be before started date" },
            { status: 400 },
          );
        }
      }

      const bookData = {
        ...(bookReading.status !== undefined && { status: bookReading.status }),
        ...(bookReading.startedAt !== undefined && {
          startedAt: bookReading.startedAt,
          startedAtPrecision: bookReading.startedAtPrecision ?? null,
        }),
        ...(bookReading.finishedAt !== undefined && {
          finishedAt: bookReading.finishedAt,
          finishedAtPrecision: bookReading.finishedAtPrecision ?? null,
        }),
        ...(bookReading.progressValue !== undefined && {
          progressValue: bookReading.progressValue,
          progressUpdatedAt:
            bookReading.progressValue === null ? null : new Date(),
        }),
        ...(bookReading.progressUnit !== undefined && {
          progressUnit: bookReading.progressUnit,
        }),
        ...(bookReading.rating !== undefined && { rating: bookReading.rating }),
        ...(bookReading.review !== undefined && { review: bookReading.review }),
      };

      const upsertedBook = await db.itemBookDetails.upsert({
        where: { itemId: id },
        create: { itemId: id, ...bookData },
        update: bookData,
      });

      // updatedItem holds the pre-write raw row; swap in the fresh one so the
      // transformed response reflects the new reading state without a refetch.
      updatedItem.bookDetails = upsertedBook;
    }

    // Update per-user article read status + scroll progress. The rules (stamping
    // readAt once, clearing it on unread) live in computeArticleReadingUpdate; we
    // read the current row so re-confirming read preserves the original readAt.
    if (articleReading !== undefined) {
      const currentArticle = await db.itemArticleDetails.findUnique({
        where: { itemId: id },
        select: { readAt: true },
      });
      const articleData = computeArticleReadingUpdate({
        patch: articleReading,
        current: currentArticle,
      });

      const upsertedArticle = await db.itemArticleDetails.upsert({
        where: { itemId: id },
        create: { itemId: id, ...articleData },
        update: articleData,
      });

      // Swap the fresh row into the pre-write response (mirrors the book path).
      updatedItem.articleDetails = upsertedArticle;
    }

    // Trigger room sync if filter-relevant fields changed
    if (filterRelevantFieldsChanged) {
      await enqueueAfterSave(
        () =>
          tasks.trigger<typeof syncItemToRoomsTask>("sync-item-to-rooms", {
            itemId: id,
            userId: user.id,
          }),
        { task: "sync-item-to-rooms", itemId: id, userId: user.id },
      );
    }

    // Log activity (fire-and-forget)
    void logActivity(user.id, "item_update", { itemId: id });

    // Mark milestone if user added their first tag
    if (shouldCompleteAddFirstTag(userTags)) {
      void markMilestoneComplete(user.id, "add_first_tag");
    }

    return NextResponse.json(transformItem(updatedItem));
  } catch (error) {
    log.error({ error }, "Item update error");
    captureServerException(error, undefined, {
      route: "PATCH /api/v1/items/[id]",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

async function handleDELETE(
  _request: NextRequest,
  {
    params,
    principal,
  }: { params: Promise<{ id: string }> } & { principal: Principal },
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const { user } = principal;

    // Someone else's item is indistinguishable from a missing one here
    const result = await deleteOwnedItem({
      supabase,
      itemId: id,
      userId: user.id,
    });
    if (result !== "deleted") {
      return NextResponse.json({ message: "Item not found" }, { status: 404 });
    }

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    log.error({ error }, "Item deletion error");
    captureServerException(error, undefined, {
      route: "DELETE /api/v1/items/[id]",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

export const GET = authedRoute({ credentials: "session" }, handleGET);
export const PATCH = authedRoute({ credentials: "session" }, handlePATCH);
export const DELETE = authedRoute({ credentials: "session" }, handleDELETE);
