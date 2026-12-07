import type { classifyUrlTask } from "@app/trigger/classify-url";
import type { CaptureSource } from "@prisma/client";
import db from "@/lib/db";
import { enqueueUserProcessing } from "@/lib/items/enqueue-user-processing";
import { markItemEnqueueFailed } from "@/lib/items/mark-enqueue-failed";
import { provisionalUrlAspect } from "@/lib/items/provisional-aspect";
import { urlDedupeKey } from "@/lib/items/url-dedupe-key";
import { createLogger } from "@/lib/logger.server";
import { markMilestoneComplete } from "@/lib/milestones";
import { captureServerException, getPostHogClient } from "@/lib/posthog-server";
import { isTriggerConfigured } from "@/lib/trigger/item-runs";
import { getHostAndPath } from "@/lib/url-utils";

const log = createLogger("lib/items/from-url");

// Upper bound on extension-captured rendered HTML. Real pages run large; this
// caps what we hand downstream so a pathological page can't balloon processing.
const MAX_CAPTURED_HTML_CHARS = 5_000_000;

/**
 * Decides whether client-supplied HTML is a usable capture. A real capture is
 * `document.documentElement.outerHTML`, which is always a serialized document
 * starting with an <html> tag. Anything empty, oversized, or not a document is
 * ignored so classification falls back to the server-side fetch instead of
 * trusting a blank/garbage capture (see classify-url). Applied here — the shared
 * choke point for every caller — so no caller can slip an unvalidated capture
 * past `classifyUrlTask`.
 */
function usableCapturedHtml(html: string | undefined): string | undefined {
  if (html === undefined || html.length === 0) return undefined;
  if (html.length > MAX_CAPTURED_HTML_CHARS) {
    log.warn(
      { htmlLength: html.length },
      "Captured HTML over size cap; falling back to server fetch",
    );
    return undefined;
  }
  // Anchored: a real capture (document.documentElement.outerHTML) *starts* with
  // <html>. Requiring it at the start rejects payloads that merely contain an
  // <html> tag somewhere in otherwise-malformed content.
  if (!/^<html[\s/>]/i.test(html)) {
    log.warn("Captured HTML is not a document; falling back to server fetch");
    return undefined;
  }
  return html;
}

/** Thrown when the provided URL is missing or not an http(s) URL. */
export class InvalidUrlError extends Error {}

const savedUrlItemSelect = {
  id: true,
  userId: true,
  kind: true,
  title: true,
  processingStatus: true,
  sourceType: true,
  sourceUrl: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Persists a URL item for a user and enqueues background classification.
 *
 * Shared by the `/api/v1/items/from-url` route and the `/save` share target so
 * both paths behave identically. A classify-url enqueue failure marks the item
 * `failed` (surfacing a Retry in the UI) rather than failing the save — the
 * item is already persisted. Without Trigger.dev configured nothing would ever
 * classify it, so it's saved `completed` as a bare webpage (its link, titled
 * with its host + path) instead.
 *
 * A link the user already saved (same `urlDedupeKey`) isn't saved again: the
 * most recent existing item comes back with `duplicate: true`, so each caller
 * can say so. `allowDuplicate` saves it anyway.
 *
 * @throws {InvalidUrlError} when `url` is not a valid http(s) URL.
 */
export async function createItemFromUrl({
  userId,
  url,
  source,
  personalAccessTokenId = null,
  html,
  allowDuplicate = false,
}: {
  userId: string;
  url: string;
  source: CaptureSource;
  /** The token that saved this item — set together with source `api` (see captureAttribution) */
  personalAccessTokenId?: string | null;
  /**
   * The page's already-rendered DOM, captured client-side by the browser
   * extension. When present, classification uses it instead of a server-side
   * fetch (see classify-url). Optional — bare-URL saves omit it.
   */
  html?: string;
  /** Save a new item even when this link is already saved */
  allowDuplicate?: boolean;
}) {
  const captured = usableCapturedHtml(html);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      throw new Error("Invalid protocol");
    }
  } catch {
    throw new InvalidUrlError("Invalid URL format");
  }

  // Seed a provisional aspect for URL-decidable kinds (video/twitter) so the
  // grid renders the processing card at its final shape and doesn't jump when
  // analysis completes. Unknowable kinds keep the grid's 4:3 default.
  const sourceUrlKey = urlDedupeKey(parsedUrl.href);
  if (!allowDuplicate && sourceUrlKey) {
    const existing = await db.item.findFirst({
      where: { userId, sourceType: "url", sourceUrlKey },
      orderBy: { createdAt: "desc" },
      select: savedUrlItemSelect,
    });
    if (existing) {
      getPostHogClient()?.capture({
        distinctId: userId,
        event: "duplicate_url_detected",
        properties: {
          item_id: existing.id,
          url_domain: parsedUrl.hostname,
          source,
        },
      });
      return { ...existing, duplicate: true };
    }
  }

  const aspectHint = provisionalUrlAspect(parsedUrl.href);
  const classify = isTriggerConfigured();

  const item = await db.item.create({
    data: {
      kind: classify ? null : "webpage",
      ...(classify ? {} : { title: getHostAndPath(parsedUrl.href) }),
      sourceType: "url",
      sourceUrl: parsedUrl.href,
      sourceUrlKey,
      captureSource: source,
      personalAccessTokenId,
      userId,
      processingStatus: classify ? "processing" : "completed",
      ...(classify && aspectHint ? { meta: { aspectHint } } : {}),
    },
    select: savedUrlItemSelect,
  });

  if (classify) {
    // A queueing hiccup must not fail the save; the item is already persisted.
    try {
      await enqueueUserProcessing<typeof classifyUrlTask>(
        "classify-url",
        {
          itemId: item.id,
          userId,
          url: parsedUrl.href,
          ...(captured !== undefined ? { html: captured } : {}),
        },
        userId,
      );
    } catch (error) {
      // Mark failed so the UI surfaces a Retry instead of spinning forever.
      // Best-effort: the item is already persisted, so a failure here must not
      // fail the save (which would error after a successful insert).
      log.warn({ error, itemId: item.id }, "Failed to trigger classify-url");
      // Report it — the enqueue call throwing is the one failure mode with no
      // Trigger run to inspect afterwards, so without this we're blind to why.
      captureServerException(error, userId, {
        route: "createItemFromUrl",
        stage: "trigger:classify-url",
        itemId: item.id,
      });
      await markItemEnqueueFailed({ itemId: item.id, context: "classify-url" });
    }
  } else {
    log.info(
      { itemId: item.id },
      "Trigger.dev not configured; saved URL without classification",
    );
  }

  getPostHogClient()?.capture({
    distinctId: userId,
    event: "item_imported_from_url",
    properties: {
      item_id: item.id,
      url_domain: parsedUrl.hostname,
      source,
      token_id: personalAccessTokenId,
      captured_html: captured !== undefined,
      allow_duplicate: allowDuplicate,
    },
  });

  void markMilestoneComplete(userId, "save_first_url");

  return { ...item, duplicate: false };
}
