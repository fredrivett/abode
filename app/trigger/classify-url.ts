import { randomUUID } from "node:crypto";
import type { ProcessingErrorReason } from "@prisma/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { logger, task, tasks } from "@trigger.dev/sdk";
import { imageSize } from "image-size";
import { truncateToTokenLimit } from "../src/lib/ai/generate-tags-from-content";
import { isJevConfigured, judgeArticleVsWebpage } from "../src/lib/ai/jev";
import { recordAiUsage } from "../src/lib/ai-costs/record-ai-usage";
import { lookupOpenLibraryBook } from "../src/lib/books/open-library";
import { classifyItemKind } from "../src/lib/classify-item-kind";
import db from "../src/lib/db";
import {
  isCapturedPdfViewer,
  isPdfContent,
} from "../src/lib/documents/pdf-url";
import { isOpenAiConfigured } from "../src/lib/embeddings";
import { withExternalService } from "../src/lib/external-service";
import {
  type BookMetadata,
  extractAllProductImageCandidates,
  extractArticleMetadata,
  extractDomain,
  extractFaviconUrl,
  hasArticleStructuredData,
  isAmazonUrl,
  type ProductImageCandidate,
  type ProductMetadata,
  parseAmazonProductLink,
} from "../src/lib/html-metadata";
import { safeFetch } from "../src/lib/http/safe-fetch";
import { selectProductImagesWithLLM } from "../src/lib/image-analysis/openai-product-image-filter";
import {
  BilledVisionError,
  identifyProductFromImage,
} from "../src/lib/image-analysis/openai-vision";
import { pruneStaleItemDetails } from "../src/lib/item-details";
import type { ForcibleKind } from "../src/lib/item-kind-reassignment";
import { markProcessingActive } from "../src/lib/items/mark-processing-active";
import {
  classifyFailureReason,
  FetchError,
  ProcessingFailure,
  reasonFromStatus,
} from "../src/lib/items/processing-error";
import { imageExtForContentType } from "../src/lib/media/rehost-image";
import { detectPlatform } from "../src/lib/platforms";
import {
  captureServerException,
  getPostHogClient,
} from "../src/lib/posthog-server";
import {
  extractReadableSignals,
  type ReadableSignals,
} from "../src/lib/readable-signals";
import { ensureBookRooms } from "../src/lib/rooms/auto-book-rooms";
import { ITEMS_BUCKET_MAX_BYTES } from "../src/lib/storage-buckets";
import type { analyzeImageTask } from "./analyze-image";
import type { enrichItemTask } from "./enrich-item";
import { handleInstagramUrl } from "./handle-instagram-url";
import { handlePdfUrl } from "./handle-pdf-url";
import { handleTwitterArticle } from "./handle-twitter-article";
import { handleTwitterUrl } from "./handle-twitter-url";
import { handleVideoUrl } from "./handle-video-url";
import { itemFailureHooks } from "./item-failure";
import {
  deleteReplacedFiles,
  reclaimReplacedStorage,
} from "./reclaim-item-storage";

type ClassifyUrlPayload = {
  itemId: string;
  userId: string;
  url: string;
  /**
   * When set, the user is manually reassigning the item's kind: skip the
   * heuristic and re-run enrichment for this kind instead. Only web-family
   * kinds are forcible (see item-kind-reassignment).
   */
  forcedKind?: ForcibleKind;
  /**
   * The page's already-rendered DOM, captured client-side by the browser
   * extension from the active tab. When present we classify/enrich against this
   * instead of a server-side fetch — the only way to see client-rendered bodies
   * and content behind the user's own session. URL classification still runs
   * first, so tweets/videos/Instagram short-circuit to their handlers regardless.
   */
  html?: string;
};

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url) {
    throw new Error(
      "Missing SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL for classify-url",
    );
  }

  if (!key) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for classify-url");
  }

  return { url, key };
}

/**
 * Downloads an image from a URL and stores it in Supabase storage.
 * Returns the file key, content type, and size for the caller to handle.
 */
type StoredImage = {
  fileKey: string;
  contentType: string;
  size: number;
  width: number;
  height: number;
};

type StoreImageResult =
  | ({ ok: true } & StoredImage)
  | { ok: false; reason: ProcessingErrorReason };

async function downloadAndStoreImage(
  imageUrl: string,
  userId: string,
  supabase: SupabaseClient,
  prefetched?: FetchedImage | null,
): Promise<StoreImageResult> {
  const fetched = prefetched ?? (await fetchImageBuffer(imageUrl));
  if (!fetched.ok) return fetched;
  const stored = await uploadImageBuffer(fetched, userId, supabase);
  // Upload to our own storage failed — infra issue, worth retrying
  if (!stored) return { ok: false, reason: "source_unreachable" };
  return { ok: true, ...stored };
}

type ImageBuffer = {
  imageUrl: string;
  buffer: Buffer;
  contentType: string;
  ext: string;
  width: number;
  height: number;
};

// Discriminated so callers that treat a failure as fatal (the direct-image
// path) can surface a precise reason, while cover-image callers still skip
// gracefully on `!ok`.
type FetchedImage = { ok: true } & ImageBuffer;
type ImageFetchResult =
  | FetchedImage
  | { ok: false; reason: ProcessingErrorReason };

async function fetchImageBuffer(imageUrl: string): Promise<ImageFetchResult> {
  try {
    // Attacker-controlled URL (og:image / direct image / product image) — route
    // through safeFetch so it can't reach internal hosts, redirect off to one,
    // or stream an unbounded body.
    const response = await safeFetch(imageUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; AbodeBot/1.0; +https://www.abode.fyi)",
      },
      maxBytes: ITEMS_BUCKET_MAX_BYTES,
    });

    if (!response.ok) {
      logger.warn("Image fetch failed: bad status", {
        imageUrl,
        status: response.status,
      });
      return { ok: false, reason: reasonFromStatus(response.status) };
    }

    // Some sites (e.g. anti-bot pages) return 200 OK with an HTML error
    // body. Trust the Content-Type header and reject anything that isn't a
    // storable raster image — HTML/JSON, and SVG/ICO/BMP, which storage
    // refuses (and SVG would be active content if ever served same-origin).
    const contentType = response.headers.get("content-type") || "";
    const ext = imageExtForContentType(contentType);
    if (!ext) {
      logger.warn("Image fetch failed: unsupported content-type", {
        imageUrl,
        contentType: contentType || "(none)",
      });
      return { ok: false, reason: "unsupported_content" };
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    // Final proof-of-image check: image-size only succeeds on a parseable
    // image header. If it throws, the bytes aren't a real image regardless
    // of what Content-Type claimed.
    let width = 0;
    let height = 0;
    try {
      const dims = imageSize(buffer);
      width = dims.width ?? 0;
      height = dims.height ?? 0;
    } catch (err) {
      logger.warn("Image fetch failed: bytes not parseable as image", {
        imageUrl,
        contentType,
        size: buffer.length,
        err,
      });
      return { ok: false, reason: "unsupported_content" };
    }

    return { ok: true, imageUrl, buffer, contentType, ext, width, height };
  } catch (error) {
    logger.error("Image fetch failed: network error", { imageUrl, error });
    return { ok: false, reason: classifyFailureReason(error) };
  }
}

async function uploadImageBuffer(
  fetched: ImageBuffer,
  userId: string,
  supabase: SupabaseClient,
): Promise<StoredImage | null> {
  const fileKey = `${userId}/${randomUUID()}${fetched.ext}`;

  const { error: uploadError } = await supabase.storage
    .from("items")
    .upload(fileKey, fetched.buffer, {
      contentType: fetched.contentType,
      upsert: false,
    });

  if (uploadError) {
    logger.error("Failed to upload image to storage", {
      imageUrl: fetched.imageUrl,
      error: uploadError,
    });
    return null;
  }

  return {
    fileKey,
    contentType: fetched.contentType,
    size: fetched.buffer.length,
    width: fetched.width,
    height: fetched.height,
  };
}

/**
 * Classifies a URL into a content type (tweet, article, image, video) and
 * processes it accordingly.
 *
 * Resolves short URLs, delegates to specialised handlers for Twitter/YouTube/
 * Vimeo/direct images, and falls back to article extraction via Readability.
 * Marks the item as `failed` on error.
 */
/**
 * Extracts readable article content and classification signals via Mozilla
 * Readability. Expensive (JSDOM + Readability + Turndown), so callers invoke it
 * lazily and only when the article/webpage decision is actually reached. The
 * pure extraction lives in `extractReadableSignals`; this wrapper adds logging.
 */
function extractReadableContent(
  html: string,
  fetchUrl: string,
  itemId: string,
): ReadableSignals {
  const signals = extractReadableSignals(html, fetchUrl);

  if (signals.error) {
    logger.warn("Failed to extract article content", {
      itemId,
      error: signals.error,
    });
  }

  if (signals.tweetIds.length > 0) {
    logger.log("Twitter embeds detected and preserved", {
      itemId,
      tweetCount: signals.tweetIds.length,
      tweetIds: signals.tweetIds,
    });
    if (signals.preservedTweetCount !== signals.tweetIds.length) {
      logger.warn("Tweet markers may have been lost during processing", {
        itemId,
        originalTweetCount: signals.tweetIds.length,
        preservedTweetCount: signals.preservedTweetCount,
        originalTweetIds: signals.tweetIds,
      });
    }
  }

  logger.log("Article content extraction result", {
    itemId,
    contentExtracted: !!signals.articleContent,
    contentLength: signals.articleContent?.length ?? 0,
    wordCount: signals.wordCount,
    linkDensity: signals.linkDensity,
    longestParagraphWords: signals.longestParagraphWords,
    readingTime: signals.readingTime,
  });

  return signals;
}

export const classifyUrlTask = task({
  id: "classify-url",
  retry: { maxAttempts: 2 },
  queue: { concurrencyLimit: 3 },
  maxDuration: 120, // 2 minutes should be plenty for fetching and classifying
  ...itemFailureHooks("classify-url"),
  run: async (payload: ClassifyUrlPayload) => {
    const { itemId, userId, url, forcedKind, html: providedHtml } = payload;

    // Advance the reaper clock — first pipeline stage
    await markProcessingActive(itemId);

    const { url: supabaseUrl, key: supabaseKey } = getSupabaseConfig();
    const supabase = createClient(supabaseUrl, supabaseKey);

    logger.log("Starting URL classification", {
      itemId,
      userId,
      url,
      forcedKind,
    });

    try {
      // Step 0: Resolve t.co short URLs (Twitter's shortener) up front so every
      // downstream detector sees the real destination.
      let resolvedUrl = url;
      let originalHostname: string | null = null;
      try {
        originalHostname = new URL(url).hostname;
      } catch {}

      if (detectPlatform(url) === "twitter" && originalHostname === "t.co") {
        logger.log("Resolving t.co short URL", { itemId, url });
        try {
          // Use a simple User-Agent for t.co resolution.
          // With browser-like User-Agents, t.co returns a JavaScript redirect instead of HTTP redirect,
          // which Node.js fetch can't follow. Simple User-Agents get proper HTTP 301/302 redirects.
          // safeFetch follows the redirect chain manually, re-validating each
          // hop, so a t.co link can't bounce us onto an internal host.
          const resolveResponse = await safeFetch(url, {
            method: "HEAD",
            headers: {
              "User-Agent": "AbodeBot/1.0",
            },
          });
          resolvedUrl = resolveResponse.url;
          logger.log("Resolved t.co URL", {
            itemId,
            originalUrl: url,
            resolvedUrl,
          });
        } catch (resolveError) {
          logger.warn(
            "Failed to resolve t.co URL, will try fetching directly",
            {
              itemId,
              url,
              error: resolveError,
            },
          );
        }
      }

      let fetchUrl = resolvedUrl;

      // Step 1: Classify from the URL alone (tweets, Twitter articles, videos) —
      // no page fetch needed for these. Skipped when a kind is forced: those
      // source-locked kinds aren't reassignable, so a forced kind can never be
      // one of them.
      const urlClassification = forcedKind
        ? null
        : classifyItemKind({
            url,
            resolvedUrl,
            contentType: null,
            html: null,
          });
      if (urlClassification?.kind === "twitter") {
        logger.log("URL classified as Twitter/X post", {
          itemId,
          url: urlClassification.url,
          tweetId: urlClassification.tweetId,
        });
        return await handleTwitterUrl(
          {
            itemId,
            userId,
            url: urlClassification.url,
            tweetId: urlClassification.tweetId,
          },
          supabase,
        );
      }
      if (urlClassification?.kind === "twitterArticle") {
        logger.log("URL classified as Twitter Article", {
          itemId,
          url: urlClassification.url,
          articleId: urlClassification.articleId,
        });
        return await handleTwitterArticle({
          itemId,
          userId,
          url: urlClassification.url,
          articleId: urlClassification.articleId,
        });
      }
      if (urlClassification?.kind === "video") {
        logger.log(`URL classified as ${urlClassification.platform} video`, {
          itemId,
          url: urlClassification.url,
          videoId: urlClassification.videoId,
        });
        return await handleVideoUrl(
          {
            itemId,
            userId,
            url: urlClassification.url,
            platform: urlClassification.platform,
            videoId: urlClassification.videoId,
          },
          supabase,
        );
      }
      if (urlClassification?.kind === "instagram") {
        logger.log("URL classified as Instagram post", {
          itemId,
          url: urlClassification.url,
          postId: urlClassification.postId,
        });
        return await handleInstagramUrl(
          {
            itemId,
            userId,
            url: urlClassification.url,
            postId: urlClassification.postId,
            mediaType: urlClassification.mediaType,
          },
          supabase,
        );
      }

      // Steps 2–4: obtain the page HTML. Normally a server-side fetch, but when
      // the extension captured the active tab's rendered DOM we trust that
      // instead — it has already run the site's JS and carries the user's own
      // session, which a server fetch never sees.
      let html: string;
      let finalContentType: string | null;

      // A capture of the browser's PDF viewer isn't the page: fetch the PDF
      // itself instead
      const capturedHtml =
        providedHtml !== undefined && isCapturedPdfViewer(providedHtml)
          ? undefined
          : providedHtml;

      if (capturedHtml !== undefined) {
        // Validated upstream (usableCapturedHtml in items/from-url): a non-empty,
        // size-bounded, document-shaped capture — a malformed/blank payload is
        // dropped there and never reaches this branch, so it can't persist an
        // empty page in place of the URL's real content.
        // No HEAD/direct-image checks: a rendered-DOM capture is by definition an
        // HTML page the user was viewing, not a raw image or unknown content-type.
        logger.log("Using extension-captured rendered HTML", {
          itemId,
          url: fetchUrl,
          htmlLength: capturedHtml.length,
        });
        html = capturedHtml;
        finalContentType = "text/html";
      } else {
        // Step 2: HEAD request to check the content type
        logger.log("Checking URL content type", { itemId, url: fetchUrl });

        let contentType: string | null = null;
        try {
          const headResponse = await safeFetch(fetchUrl, {
            method: "HEAD",
            headers: {
              "User-Agent":
                "Mozilla/5.0 (compatible; AbodeBot/1.0; +https://www.abode.fyi)",
            },
          });
          contentType = headResponse.headers.get("content-type");
        } catch {
          logger.log("HEAD request failed, will try GET", {
            itemId,
            url: fetchUrl,
          });
        }

        // Step 3: Direct image URL (by extension or content-type). Skipped when a
        // kind is forced — image isn't a reassignable target.
        if (
          !forcedKind &&
          classifyItemKind({ url, resolvedUrl, contentType, html: null })
            ?.kind === "image"
        ) {
          logger.log("URL classified as direct image", {
            itemId,
            url: fetchUrl,
          });
          return await handleImageUrl(itemId, userId, fetchUrl, supabase);
        }

        // Step 3b: A PDF (by content type, or a .pdf path served as a generic
        // file) becomes a document. Skipped when a kind is forced, like images
        if (!forcedKind && isPdfContent({ url: fetchUrl, contentType })) {
          logger.log("URL classified as PDF", { itemId, url: fetchUrl });
          return await handlePdfUrl({
            itemId,
            userId,
            url: fetchUrl,
            supabase,
          });
        }

        // Step 4: Fetch the full page content
        logger.log("Fetching page content", { itemId, url: fetchUrl });

        const response = await safeFetch(fetchUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (compatible; AbodeBot/1.0; +https://www.abode.fyi)",
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
        });

        // Amazon refuses datacentre IPs with a 503, or a 202 whose body is a bot
        // challenge, so there they're a block rather than an outage or a page
        const { status } = response;
        if (
          isAmazonUrl(response.url) &&
          (status === 503 ||
            status === 202 ||
            reasonFromStatus(status) === "source_blocked")
        ) {
          logger.warn("Amazon blocked the page fetch", {
            itemId,
            url: response.url,
            status,
          });
          const captured = await captureBlockedAmazonProduct({
            itemId,
            userId,
            url: response.url,
            forcedKind,
            supabase,
          });
          if (captured) return captured;
          throw new ProcessingFailure(
            "source_blocked",
            `Amazon blocked the page fetch: ${status}`,
          );
        }

        if (!response.ok) {
          throw new FetchError(status, fetchUrl);
        }

        // The GET follows redirects (amzn.eu → amazon.co.uk, bit.ly, etc.) —
        // classify and extract against the destination so URL-pattern signals
        // (book/product detection) and relative URLs resolve correctly.
        if (response.url && response.url !== fetchUrl) {
          logger.log("URL redirected during fetch", {
            itemId,
            from: fetchUrl,
            to: response.url,
          });
          resolvedUrl = response.url;
          fetchUrl = response.url;
        }

        finalContentType = response.headers.get("content-type");
        // Some servers don't answer HEAD: catch a PDF before reading it as text
        if (
          !forcedKind &&
          isPdfContent({ url: fetchUrl, contentType: finalContentType })
        ) {
          logger.log("URL classified as PDF after GET", {
            itemId,
            url: fetchUrl,
          });
          await response.body?.cancel();
          return await handlePdfUrl({
            itemId,
            userId,
            url: fetchUrl,
            supabase,
          });
        }
        html = await response.text();
      }

      // Step 5: Classify from the page body — image re-check (some servers don't
      // answer HEAD), then book, product, and finally article vs generic webpage.
      // Article extraction (Readability) is expensive, so it runs lazily and only
      // when the classifier actually needs the readable-content signals.
      let readableContent: ReadableSignals | null = null;
      const getReadableContent = () => {
        if (!readableContent) {
          readableContent = extractReadableContent(html, fetchUrl, itemId);
        }
        return readableContent;
      };

      const classification = classifyItemKind({
        url,
        resolvedUrl,
        contentType: finalContentType,
        html,
        getArticleSignals: () => {
          const c = getReadableContent();
          return {
            wordCount: c.wordCount,
            linkDensity: c.linkDensity,
            longestParagraphWords: c.longestParagraphWords,
          };
        },
        forcedKind,
      });

      if (classification?.kind === "image") {
        logger.log("URL classified as image after GET", {
          itemId,
          url: fetchUrl,
        });
        return await handleImageUrl(itemId, userId, fetchUrl, supabase);
      }

      if (classification?.kind === "book") {
        logger.log("URL classified as book", {
          itemId,
          url: fetchUrl,
          title: classification.bookMeta.title,
          authors: classification.bookMeta.authors,
          isbn: classification.bookMeta.isbn,
        });
        return await handleBookUrl(
          itemId,
          userId,
          classification.bookMeta,
          supabase,
        );
      }

      if (classification?.kind === "product") {
        const candidates = extractAllProductImageCandidates(html, fetchUrl);
        logger.log("URL classified as product", {
          itemId,
          url: fetchUrl,
          title: classification.productMeta.title,
          brand: classification.productMeta.brand,
          price: classification.productMeta.price,
          candidateCount: candidates.length,
        });
        return await handleProductUrl(
          itemId,
          userId,
          classification.productMeta,
          candidates,
          supabase,
        );
      }

      // Article or generic webpage. The structural heuristic decides this, but
      // it's the one item-kind call known to misfire (metadata-less essays vs
      // link-dense hubs) — so when Jev is configured we let its calibrated
      // judgement override a *heuristic* result (never a user's forced kind).
      const heuristicKind: "article" | "webpage" =
        classification?.kind === "article" ? "article" : "webpage";
      let itemKind: "article" | "webpage" = heuristicKind;
      const metadata =
        classification && "metadata" in classification
          ? classification.metadata
          : extractArticleMetadata(html, fetchUrl);
      const { articleContent, readingTime, wordCount } = getReadableContent();

      // Only refine the *fuzzy* article/webpage call: when the publisher
      // declares an article via structured metadata that decision is
      // authoritative, so Jev must not be allowed to demote it.
      if (!forcedKind && isJevConfigured() && !hasArticleStructuredData(html)) {
        const readable = getReadableContent();
        const jev = await judgeArticleVsWebpage({
          title: metadata.title,
          description: metadata.description,
          content: readable.articleContent,
          linkDensity: readable.linkDensity,
          longestParagraphWords: readable.longestParagraphWords,
          wordCount: readable.wordCount,
        });
        if (jev.decision && jev.decision !== heuristicKind) {
          logger.log("Jev refined item kind", {
            itemId,
            from: heuristicKind,
            to: jev.decision,
            probability: jev.probability,
          });
          itemKind = jev.decision;
        }
        // A billed call must be recorded even when its verdict was inconclusive
        // (usage is present only when a call actually completed).
        if (jev.usage && jev.model) {
          recordAiUsage({
            userId,
            itemId,
            itemKind,
            provider: "typesafe",
            operation: "kind_classification",
            model: jev.model,
            inputTokens: jev.usage.inputTokens,
            outputTokens: jev.usage.outputTokens,
          });
        }
      }

      logger.log(`URL classified as ${itemKind}`, {
        itemId,
        url,
        title: metadata.title,
        domain: metadata.domain,
        hasOgImage: !!metadata.ogImage,
        hasContent: !!articleContent,
        wordCount,
      });

      // Download cover image if available
      let coverResult: {
        fileKey: string;
        size: number;
        width: number;
        height: number;
      } | null = null;
      if (metadata.ogImage) {
        logger.log("Downloading cover image", {
          itemId,
          ogImage: metadata.ogImage,
        });

        const result = await downloadAndStoreImage(
          metadata.ogImage,
          userId,
          supabase,
        );

        if (result.ok) {
          coverResult = {
            fileKey: result.fileKey,
            size: result.size,
            width: result.width,
            height: result.height,
          };
          logger.log("Cover image stored", {
            itemId,
            coverFileKey: result.fileKey,
          });
        }
      }

      // Re-host the site favicon: the grid card's byline icon, and the
      // link-card fallback's visual anchor when there's no cover.
      // Best-effort: an optional enhancement that must never fail capture.
      let faviconResult: { fileKey: string } | null = null;
      try {
        const faviconUrl = extractFaviconUrl(html, fetchUrl);
        if (faviconUrl) {
          const stored = await downloadAndStoreImage(
            faviconUrl,
            userId,
            supabase,
          );
          if (stored.ok) {
            faviconResult = { fileKey: stored.fileKey };
            logger.log("Favicon stored", {
              itemId,
              faviconFileKey: stored.fileKey,
            });
          }
        }
      } catch (error) {
        logger.warn("Favicon fetch failed; continuing without it", {
          itemId,
          error,
        });
      }

      // Update item with data and reconcile cover image storage
      const replacedFileKeys = await db.$transaction(async (tx) => {
        // Reclaim the previous cover's storage before overwriting meta
        const oldFileKeys = await reclaimReplacedStorage(tx, {
          itemId,
          userId,
          addedBytes: coverResult?.size ?? 0,
        });

        await tx.item.update({
          where: { id: itemId, userId },
          data: {
            kind: itemKind,
            title: metadata.title,
            description: metadata.description,
            // Clear file columns the new kind doesn't use so they never point
            // at a blob deleteReplacedFiles is about to remove
            fileKey: null,
            coverFileKey: coverResult ? coverResult.fileKey : null,
            faviconFileKey: faviconResult ? faviconResult.fileKey : null,
            meta: {
              originalName: metadata.title,
              ...(coverResult && { coverSize: coverResult.size }),
              // Sizes the grid card's cover band (see articleCoverAspect)
              ...(coverResult &&
                coverResult.width > 0 &&
                coverResult.height > 0 && {
                  coverWidth: coverResult.width,
                  coverHeight: coverResult.height,
                }),
            },
          },
        });

        // Drop detail rows from a prior kind (e.g. this was a product before)
        await pruneStaleItemDetails(tx, itemId, itemKind);

        return oldFileKeys;
      });

      // Delete the previous blobs now the new cover/favicon are committed
      await deleteReplacedFiles(
        supabase,
        replacedFileKeys,
        [coverResult?.fileKey, faviconResult?.fileKey].filter(
          (key): key is string => Boolean(key),
        ),
      );

      // Upsert article details record (idempotent for retries, only for articles with real content)
      if (itemKind === "article") {
        const articleDetailsData = {
          author: metadata.author,
          domain: metadata.domain,
          publishedAt: metadata.publishedAt,
          readingTime,
          content: articleContent,
        };
        await db.itemArticleDetails.upsert({
          where: { itemId },
          create: { itemId, ...articleDetailsData },
          update: articleDetailsData,
        });
      }

      logger.log(`${itemKind} processing complete`, { itemId });

      // Trigger enrichment (tags, text embedding, room sync)
      const sourceText =
        articleContent ??
        [metadata.title, metadata.description].filter(Boolean).join(" ");

      logger.log("Triggering item enrichment", { itemId, userId });
      await tasks.trigger<typeof enrichItemTask>("enrich-item", {
        itemId,
        userId,
        sourceText: truncateToTokenLimit(sourceText, 8191),
      });

      return {
        success: true,
        itemId,
        kind: itemKind,
        metadata: {
          title: metadata.title,
          domain: metadata.domain,
          hasCover: !!coverResult,
        },
      };
    } catch (error) {
      // Reported, and the item marked failed, once no retry is left
      // (itemFailureHooks)
      logger.error("URL classification attempt failed", { itemId, error });
      throw error;
    }
  },
});

async function handleImageUrl(
  itemId: string,
  userId: string,
  url: string,
  supabase: SupabaseClient,
) {
  logger.log("Processing as image URL", { itemId, url });

  // Download and store the image
  const imageResult = await downloadAndStoreImage(url, userId, supabase);

  if (!imageResult.ok) {
    // Classified as a direct image but the bytes couldn't be fetched/stored;
    // surface the precise reason (blocked / not-found / unsupported / unreachable)
    throw new ProcessingFailure(
      imageResult.reason,
      "Failed to download image from URL",
    );
  }

  // Update item with image data and reconcile storage
  const replacedFileKeys = await db.$transaction(async (tx) => {
    // Reclaim the previous file's storage before overwriting meta
    const oldFileKeys = await reclaimReplacedStorage(tx, {
      itemId,
      userId,
      addedBytes: imageResult.size,
    });

    await tx.item.update({
      where: { id: itemId, userId },
      data: {
        kind: "image",
        fileKey: imageResult.fileKey,
        // An image has no separate cover; clear any stale one
        coverFileKey: null,
        // Only article/webpage items carry a favicon — clear a stale one
        faviconFileKey: null,
        meta: {
          size: imageResult.size,
          type: imageResult.contentType,
          originalUrl: url,
          ...(imageResult.width > 0 && { width: imageResult.width }),
          ...(imageResult.height > 0 && { height: imageResult.height }),
        },
      },
    });

    // Drop detail rows from a prior kind (e.g. this was an article before)
    await pruneStaleItemDetails(tx, itemId, "image");

    return oldFileKeys;
  });

  // Delete the previous blobs now the new image is committed
  await deleteReplacedFiles(supabase, replacedFileKeys, [imageResult.fileKey]);

  await tasks.trigger<typeof analyzeImageTask>(
    "analyze-image",
    {
      itemId,
      userId,
      fileKey: imageResult.fileKey,
    },
    { concurrencyKey: userId },
  );

  logger.log("Image URL processing complete, analysis triggered", { itemId });

  return {
    success: true,
    itemId,
    kind: "image" as const,
    fileKey: imageResult.fileKey,
  };
}

/**
 * Save an Amazon product whose page we were refused, from what we can still
 * reach: its image (served by ASIN from Amazon's image host), Open Library for a
 * book's details, and the image itself for a name when that has none.
 *
 * Returns null when it can't do better than the item's current state, leaving
 * the caller to fail the run as blocked.
 */
async function captureBlockedAmazonProduct({
  itemId,
  userId,
  url,
  forcedKind,
  supabase,
}: {
  itemId: string;
  userId: string;
  url: string;
  forcedKind: ForcibleKind | undefined;
  supabase: SupabaseClient;
}) {
  const link = parseAmazonProductLink(url);
  if (!link || forcedKind === "article" || forcedKind === "webpage") {
    return null;
  }

  const item = await db.item.findUniqueOrThrow({
    where: { id: itemId, userId },
    select: {
      processingStatus: true,
      title: true,
      description: true,
      coverFileKey: true,
    },
  });
  // A background re-run of an item we already captured, likely from the full page
  if (item.processingStatus === "completed") return null;

  const imageUrl = `https://images-na.ssl-images-amazon.com/images/P/${link.asin}.jpg`;
  const fetched = await fetchImageBuffer(imageUrl);
  // An ASIN without an image gets a 1×1 placeholder, not a 404
  const image = fetched.ok && fetched.width > 1 ? fetched : null;
  // Saving without an image would drop the cover an earlier capture stored
  if (!image && item.coverFileKey) return null;

  const book = link.isbn
    ? await lookupOpenLibraryBook(link.isbn).catch((error) => {
        logger.warn("Open Library lookup failed", { itemId, error });
        captureServerException(error, userId, {
          source: "classify-url:open-library",
          itemId,
        });
        return null;
      })
    : null;
  const identified =
    image && !book ? await identifyFromImage({ image, itemId, userId }) : null;

  // Changing an item's type re-runs this: keep what an earlier capture found
  const title =
    item.title ?? book?.title ?? identified?.title ?? link.slugTitle;
  if (!image && !title) return null;

  const isBook = forcedKind ? forcedKind === "book" : link.isBook;
  getPostHogClient()?.capture({
    distinctId: userId,
    event: "blocked_amazon_link_captured",
    properties: {
      item_id: itemId,
      kind: isBook ? "book" : "product",
      has_image: !!image,
      title_source: book
        ? "open_library"
        : identified?.title
          ? "image"
          : link.slugTitle
            ? "link"
            : null,
    },
  });

  const shared = {
    title,
    description: item.description,
    domain: extractDomain(url),
    ogImage: image ? imageUrl : null,
  };
  if (isBook) {
    return await handleBookUrl(
      itemId,
      userId,
      {
        ...shared,
        authors: book?.authors ?? identified?.authors ?? [],
        isbn: link.isbn,
        publisher: book?.publisher ?? null,
        publishedAt: book?.publishedAt ?? null,
        pageCount: book?.pageCount ?? null,
      },
      supabase,
      image,
    );
  }
  return await handleProductUrl(
    itemId,
    userId,
    {
      ...shared,
      price: null,
      currency: null,
      brand: null,
      availability: null,
      imageUrls: image ? [imageUrl] : [],
    },
    image ? [{ url: imageUrl, source: "og" }] : [],
    supabase,
    image,
  );
}

/** Name a product from its image, or null without OpenAI or when it fails */
async function identifyFromImage({
  image,
  itemId,
  userId,
}: {
  image: ImageBuffer;
  itemId: string;
  userId: string;
}) {
  const recordUsage = ({
    model,
    usage,
  }: {
    model: string;
    usage: { promptTokens: number; completionTokens: number };
  }) =>
    recordAiUsage({
      userId,
      itemId,
      provider: "openai",
      operation: "vision_analysis",
      model,
      inputTokens: usage.promptTokens,
      outputTokens: usage.completionTokens,
      source: "ingestion",
    });

  return withExternalService({
    isConfigured: isOpenAiConfigured,
    run: async () => {
      const result = await identifyProductFromImage(
        image.buffer,
        image.contentType,
      );
      recordUsage(result);
      return result.product;
    },
    onSkip: () => null,
    onError: (error) => {
      // An unusable response was still billed
      if (error instanceof BilledVisionError) recordUsage(error.billed);
      logger.warn("Couldn't name the product from its image", {
        itemId,
        error,
      });
      captureServerException(error, userId, {
        source: "classify-url:product-image",
        itemId,
      });
      return null;
    },
  });
}

const MAX_PRODUCT_IMAGES = 8;
const DOWNLOAD_BUDGET = 20;

const SOURCE_RANK: Record<ProductImageCandidate["source"], number> = {
  "json-ld": 0,
  og: 1,
  dom: 2,
};

async function handleBookUrl(
  itemId: string,
  userId: string,
  bookMeta: BookMetadata,
  supabase: SupabaseClient,
  /**
   * The cover's bytes, from a caller that has little else to save: failing to
   * store them fails the attempt, to be retried, rather than dropping the cover
   */
  prefetchedCover?: FetchedImage | null,
) {
  // Download the cover image (single og:image, like articles)
  let coverResult: {
    fileKey: string;
    size: number;
    width: number;
    height: number;
  } | null = null;
  if (bookMeta.ogImage) {
    const result = await downloadAndStoreImage(
      bookMeta.ogImage,
      userId,
      supabase,
      prefetchedCover,
    );
    if (result.ok) {
      coverResult = {
        fileKey: result.fileKey,
        size: result.size,
        width: result.width,
        height: result.height,
      };
      logger.log("Book cover stored", { itemId, coverFileKey: result.fileKey });
    } else if (prefetchedCover) {
      throw new ProcessingFailure(result.reason, "Failed to store book cover");
    }
  }

  const replacedFileKeys = await db.$transaction(async (tx) => {
    // Reclaim the previous cover's storage before overwriting meta
    const oldFileKeys = await reclaimReplacedStorage(tx, {
      itemId,
      userId,
      addedBytes: coverResult?.size ?? 0,
    });

    await tx.item.update({
      where: { id: itemId, userId },
      data: {
        kind: "book",
        title: bookMeta.title,
        description: bookMeta.description,
        // Clear file columns the new kind doesn't use so they never point
        // at a blob deleteReplacedFiles is about to remove
        fileKey: null,
        coverFileKey: coverResult ? coverResult.fileKey : null,
        faviconFileKey: null,
        meta: {
          originalName: bookMeta.title,
          ...(coverResult && { coverSize: coverResult.size }),
          // Cover aspect ratio drives the book display (see lib/book-cover.ts)
          ...(coverResult &&
            coverResult.width > 0 &&
            coverResult.height > 0 && {
              coverWidth: coverResult.width,
              coverHeight: coverResult.height,
            }),
        },
      },
    });

    // Drop detail rows from a prior kind (e.g. this was an article before).
    // Keep image details only if a cover will be analysed to refresh them.
    await pruneStaleItemDetails(tx, itemId, "book", {
      keepImageDetails: !!coverResult,
    });

    return oldFileKeys;
  });

  // Delete the previous blobs now the new cover is committed
  await deleteReplacedFiles(
    supabase,
    replacedFileKeys,
    coverResult ? [coverResult.fileKey] : [],
  );

  const bookDetailsData = {
    authors: bookMeta.authors,
    publisher: bookMeta.publisher,
    publishedAt: bookMeta.publishedAt,
    isbn: bookMeta.isbn,
    pageCount: bookMeta.pageCount,
    domain: bookMeta.domain,
  };
  await db.itemBookDetails.upsert({
    where: { itemId },
    create: { itemId, ...bookDetailsData },
    update: bookDetailsData,
  });

  // The user now owns a book — materialize their book shelves (idempotent).
  await ensureBookRooms(userId);

  logger.log("Book processing complete, triggering enrichment", { itemId });

  const sourceText = [
    bookMeta.title,
    bookMeta.authors.join(", "),
    bookMeta.description,
  ]
    .filter(Boolean)
    .join(" ");

  await triggerEnrichment({
    itemId,
    userId,
    sourceText,
    coverFileKey: coverResult?.fileKey ?? null,
  });

  return {
    success: true,
    itemId,
    kind: "book" as const,
    metadata: {
      title: bookMeta.title,
      domain: bookMeta.domain,
      authors: bookMeta.authors,
      isbn: bookMeta.isbn,
      hasCover: !!coverResult,
    },
  };
}

async function handleProductUrl(
  itemId: string,
  userId: string,
  productMeta: ProductMetadata,
  candidates: ProductImageCandidate[],
  supabase: SupabaseClient,
  /** The only candidate's bytes; required to be stored, as in handleBookUrl */
  prefetchedImage?: FetchedImage | null,
) {
  logger.log("Product image candidates extracted", {
    itemId,
    count: candidates.length,
    candidates: candidates.map((c, i) => ({
      i,
      source: c.source,
      url: c.url,
    })),
  });

  let pickedCandidates: ProductImageCandidate[] = candidates;
  if (candidates.length > 1) {
    const {
      indices: keptIndices,
      usage,
      model,
    } = await selectProductImagesWithLLM({
      imageUrls: candidates.map((c) => c.url),
      productTitle: productMeta.title,
      domain: productMeta.domain,
    });

    if (usage && model) {
      recordAiUsage({
        userId,
        itemId,
        provider: "openai",
        operation: "image_filtering",
        model,
        inputTokens: usage.promptTokens,
        outputTokens: usage.completionTokens,
        source: "ingestion",
      });
    }

    const keptSet = new Set(keptIndices);
    pickedCandidates = keptIndices.map((i) => candidates[i]);
    logger.log("Product images filtered by LLM", {
      itemId,
      keptCount: pickedCandidates.length,
      droppedCount: candidates.length - pickedCandidates.length,
      kept: pickedCandidates.map((c) => c.url),
      dropped: candidates.filter((_, i) => !keptSet.has(i)).map((c) => c.url),
    });
  }

  const toFetch = pickedCandidates.slice(0, DOWNLOAD_BUDGET);

  const fetched = await Promise.all(
    toFetch.map(async (candidate) => {
      const result =
        prefetchedImage?.imageUrl === candidate.url
          ? prefetchedImage
          : await fetchImageBuffer(candidate.url);
      return result.ok
        ? { ...result, source: candidate.source }
        : { url: candidate.url, source: candidate.source, ok: false as const };
    }),
  );

  logger.log("Product images fetched", {
    itemId,
    attempted: fetched.length,
    succeeded: fetched.filter((f) => f.ok).length,
    failed: fetched.filter((f) => !f.ok).length,
    results: fetched.map((f) =>
      f.ok
        ? {
            url: f.imageUrl,
            source: f.source,
            ok: true,
            contentType: f.contentType,
            size: f.buffer.length,
            width: f.width,
            height: f.height,
          }
        : { url: f.url, source: f.source, ok: false },
    ),
  });

  type FetchedCandidate = Extract<(typeof fetched)[number], { ok: true }>;
  const fetchedNonNull = fetched.filter((r): r is FetchedCandidate => r.ok);

  // Order: source priority first (json-ld > og > dom), then largest dim desc
  fetchedNonNull.sort((a, b) => {
    const rankDiff = SOURCE_RANK[a.source] - SOURCE_RANK[b.source];
    if (rankDiff !== 0) return rankDiff;
    return Math.max(b.width, b.height) - Math.max(a.width, a.height);
  });

  const toStore = fetchedNonNull.slice(0, MAX_PRODUCT_IMAGES);
  const cutFromStorage = fetchedNonNull.slice(MAX_PRODUCT_IMAGES);
  if (cutFromStorage.length > 0) {
    logger.log("Product images dropped after sort (over MAX_PRODUCT_IMAGES)", {
      itemId,
      cut: cutFromStorage.map((f) => ({
        url: f.imageUrl,
        source: f.source,
        width: f.width,
        height: f.height,
      })),
    });
  }

  const uploaded = await Promise.all(
    toStore.map(async (item) => {
      const result = await uploadImageBuffer(item, userId, supabase);
      return result ? { ...result, url: item.imageUrl } : null;
    }),
  );

  const storedImages = uploaded.filter(
    (
      r,
    ): r is {
      fileKey: string;
      contentType: string;
      size: number;
      width: number;
      height: number;
      url: string;
    } => r !== null,
  );

  if (prefetchedImage && storedImages.length === 0) {
    throw new ProcessingFailure(
      "source_unreachable",
      "Failed to store product image",
    );
  }

  logger.log("Product images stored", {
    itemId,
    count: storedImages.length,
    coverUrl: storedImages[0]?.url ?? null,
    images: storedImages.map((s) => ({
      url: s.url,
      fileKey: s.fileKey,
      width: s.width,
      height: s.height,
      size: s.size,
    })),
  });

  const coverFileKey = storedImages[0]?.fileKey ?? null;
  const coverSize = storedImages[0]?.size ?? 0;

  const replacedFileKeys = await db.$transaction(async (tx) => {
    // Reclaim the previous images' storage before overwriting meta. Storage is
    // accounted per the cover only (meta.coverSize), matching reconcile-user-data.
    const oldFileKeys = await reclaimReplacedStorage(tx, {
      itemId,
      userId,
      addedBytes: coverSize,
    });

    await tx.item.update({
      where: { id: itemId, userId },
      data: {
        kind: "product",
        title: productMeta.title,
        description: productMeta.description,
        // Clear file columns the new kind doesn't use so they never point
        // at a blob deleteReplacedFiles is about to remove
        fileKey: null,
        coverFileKey,
        faviconFileKey: null,
        meta: {
          originalName: productMeta.title,
          ...(coverSize > 0 && { coverSize }),
        },
      },
    });

    // Drop detail rows from a prior kind (e.g. this was an article before).
    // Keep image details only if a cover will be analysed to refresh them.
    await pruneStaleItemDetails(tx, itemId, "product", {
      keepImageDetails: !!coverFileKey,
    });

    return oldFileKeys;
  });

  // Delete the previous blobs now the new images are committed
  await deleteReplacedFiles(
    supabase,
    replacedFileKeys,
    storedImages.map((image) => image.fileKey),
  );

  const productDetailsData = {
    domain: productMeta.domain,
    brand: productMeta.brand,
    price: productMeta.price,
    currency: productMeta.currency,
    availability: productMeta.availability,
    images: storedImages.map(({ fileKey, url, width, height }) => ({
      fileKey,
      url,
      ...(width > 0 && { width }),
      ...(height > 0 && { height }),
    })),
  };
  await db.itemProductDetails.upsert({
    where: { itemId },
    create: { itemId, ...productDetailsData },
    update: productDetailsData,
  });

  logger.log("Product processing complete, triggering enrichment", {
    itemId,
    imageCount: storedImages.length,
  });

  const sourceText = [
    productMeta.title,
    productMeta.description,
    productMeta.brand,
  ]
    .filter(Boolean)
    .join(" ");

  await triggerEnrichment({ itemId, userId, sourceText, coverFileKey });

  return {
    success: true,
    itemId,
    kind: "product" as const,
    metadata: {
      title: productMeta.title,
      domain: productMeta.domain,
      price: productMeta.price,
      brand: productMeta.brand,
      imageCount: storedImages.length,
    },
  };
}

/**
 * Queue a book or product's one enrichment (tags, text embedding, room sync).
 * With a cover, analyze-image runs it and blends the item's text with the
 * cover's objects/OCR, like analyze-media-cover for tweets — a second,
 * text-only enrich queued beside it would race it for tags and the text vector
 * and bill both. Without a cover, enrich from the text alone.
 */
async function triggerEnrichment({
  itemId,
  userId,
  sourceText,
  coverFileKey,
}: {
  itemId: string;
  userId: string;
  sourceText: string;
  coverFileKey: string | null;
}) {
  if (coverFileKey) {
    await tasks.trigger<typeof analyzeImageTask>(
      "analyze-image",
      { itemId, userId, fileKey: coverFileKey, extraSourceText: sourceText },
      { concurrencyKey: userId },
    );
    return;
  }
  await tasks.trigger<typeof enrichItemTask>("enrich-item", {
    itemId,
    userId,
    sourceText: truncateToTokenLimit(sourceText, 8191),
  });
}
