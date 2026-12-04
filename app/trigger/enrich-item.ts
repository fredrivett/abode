import { logger, task, tasks } from "@trigger.dev/sdk";
import {
  buildEmbeddingText,
  generateTagsFromText,
  truncateToTokenLimit,
} from "../src/lib/ai/generate-tags-from-content";
import { recordAiUsage } from "../src/lib/ai-costs/record-ai-usage";
import db from "../src/lib/db";
import {
  generateTextEmbedding,
  isOpenAiConfigured,
  upsertTextVector,
} from "../src/lib/embeddings";
import { alertAdminsOfItemFailure } from "../src/lib/items/failure-alert";
import { markProcessingActive } from "../src/lib/items/mark-processing-active";
import { isAiProviderOutage } from "../src/lib/items/processing-error";
import { captureServerException } from "../src/lib/posthog-server";
import { itemFailureHooks } from "./item-failure";
import type { syncItemToRoomsTask } from "./sync-item-to-rooms";

const EMBEDDING_TOKEN_LIMIT = 8191;

type EnrichItemPayload = {
  itemId: string;
  userId: string;
  precomputedTags?: string[];
  sourceText?: string;
};

export const enrichItemTask = task({
  id: "enrich-item",
  retry: { maxAttempts: 2 },
  maxDuration: 120,
  ...itemFailureHooks("enrich-item"),
  run: async (payload: EnrichItemPayload) => {
    const { itemId, userId, precomputedTags, sourceText } = payload;

    // Advance the reaper clock — this is a chained pipeline stage
    await markProcessingActive(itemId);

    logger.log("Starting item enrichment", { itemId, userId });

    // Set when the AI provider is out (no credit, revoked key): the item still
    // completes, without tags or a text vector, like a deployment without
    // OpenAI. It's reported so admins hear of it, and marked with
    // processingError so /admin/processing lists it for a reprocess once the
    // provider is back.
    let aiOutage = false;
    const reportAiOutage = async (error: unknown, step: string) => {
      aiOutage = true;
      logger.warn("AI provider unavailable — completing without it", {
        itemId,
        step,
      });
      captureServerException(error, userId, {
        task: "enrich-item",
        itemId,
        degraded: step,
      });
      await alertAdminsOfItemFailure({
        reason: "ai_provider_unavailable",
        task: "enrich-item",
        itemId,
        error,
      });
    };

    try {
      let tags: string[] = [];

      if (precomputedTags) {
        tags = precomputedTags;
        logger.log("Using precomputed tags", { itemId, tagCount: tags.length });
      } else if (sourceText && isOpenAiConfigured()) {
        logger.log("Generating tags from source text", {
          itemId,
          sourceTextLength: sourceText.length,
        });
        try {
          tags = await generateTagsFromText(sourceText);
          logger.log("Tags generated", { itemId, tagCount: tags.length });
        } catch (error) {
          if (!isAiProviderOutage(error)) throw error;
          await reportAiOutage(error, "tags");
        }
      } else if (sourceText) {
        logger.log("OpenAI not configured — skipping tag generation", {
          itemId,
        });
      } else {
        logger.log("No tags or source text provided, skipping tag generation", {
          itemId,
        });
      }

      // Update item with tags and mark as completed. In degraded mode (no
      // OpenAI) `tags` is empty; don't overwrite an item's existing tags with []
      // on a reprocess — preserve prior enrichment. When OpenAI is configured,
      // keep the existing behavior (tags are always written).
      const preserveExistingTags =
        tags.length === 0 && (!isOpenAiConfigured() || aiOutage);
      await db.item.update({
        where: { id: itemId, userId },
        data: {
          ...(preserveExistingTags ? {} : { tags }),
          processingStatus: "completed",
          // Marks a degraded completion for /admin/processing; any other
          // completion clears it
          processingError: aiOutage ? "ai_provider_unavailable" : null,
        },
      });

      logger.log("Item updated with tags and marked completed", {
        itemId,
        tagCount: tags.length,
      });

      // Build embedding text from tags + source text
      const rawEmbeddingText = buildEmbeddingText(tags, sourceText);

      if (rawEmbeddingText && isOpenAiConfigured() && !aiOutage) {
        const embeddingInput = truncateToTokenLimit(
          rawEmbeddingText,
          EMBEDDING_TOKEN_LIMIT,
        );

        logger.log("Generating text embedding", {
          itemId,
          embeddingInputLength: embeddingInput.length,
        });

        let embedded: Awaited<ReturnType<typeof generateTextEmbedding>> | null =
          null;
        try {
          embedded = await generateTextEmbedding(embeddingInput);
        } catch (error) {
          if (!isAiProviderOutage(error)) throw error;
          // Tags were saved, so missing-text-vector lists the item for the
          // cheap embedding heal; no marker, which would route it to a paid
          // full re-run
          await reportAiOutage(error, "text_embedding");
        }

        if (embedded) {
          // Record the billed embedding call before persistence — a failure of
          // the DB write below must not drop the cost of a request already made.
          recordAiUsage({
            userId,
            itemId,
            provider: "openai",
            operation: "text_embedding",
            model: "text-embedding-3-small",
            totalTokens: embedded.totalTokens,
            source: "ingestion",
          });

          const textVectorId = await upsertTextVector({
            itemId,
            userId,
            model: "text-embedding-3-small",
            embedding: embedded.embedding,
          });

          logger.log("Text embedding stored", { itemId, textVectorId });
        }
      } else if (rawEmbeddingText) {
        logger.log(
          "OpenAI not configured or unavailable — skipping text embedding (semantic search disabled for this item)",
          { itemId },
        );
      } else {
        logger.log("No content for embedding, skipping", { itemId });
      }

      // Trigger smart room sync
      logger.log("Triggering smart room sync", { itemId, userId });
      await tasks.trigger<typeof syncItemToRoomsTask>("sync-item-to-rooms", {
        itemId,
        userId,
      });

      return {
        success: true,
        itemId,
        tagCount: tags.length,
      };
    } catch (error) {
      // Reported, and the item marked failed, once no retry is left
      // (itemFailureHooks)
      logger.error("Item enrichment attempt failed", { itemId, error });
      throw error;
    }
  },
});
