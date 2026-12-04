import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The classify-url task pulls in db, Supabase, the Trigger SDK, network fetches
// and every kind-specific handler. We mock the side-effecting edges and keep the
// pure classification logic (classifyItemKind + Readability signals) real, so
// these tests exercise the actual decision: does a provided rendered DOM replace
// the server-side fetch, and does URL-based kind detection still win?
const {
  mockSafeFetch,
  mockUpload,
  mockItemUpdate,
  mockItemUpdateMany,
  mockArticleUpsert,
  mockTrigger,
  mockMarkProcessingActive,
  mockReclaim,
  mockDeleteReplaced,
  mockPruneStaleDetails,
  mockHandleVideoUrl,
  mockHandleTwitterUrl,
  mockHandleTwitterArticle,
  mockHandleInstagramUrl,
  mockHandlePdfUrl,
} = vi.hoisted(() => ({
  mockSafeFetch: vi.fn(),
  mockUpload: vi.fn(),
  mockItemUpdate: vi.fn(),
  mockItemUpdateMany: vi.fn(),
  mockArticleUpsert: vi.fn(),
  mockTrigger: vi.fn(),
  mockMarkProcessingActive: vi.fn(),
  mockReclaim: vi.fn(),
  mockDeleteReplaced: vi.fn(),
  mockPruneStaleDetails: vi.fn(),
  mockHandleVideoUrl: vi.fn(),
  mockHandleTwitterUrl: vi.fn(),
  mockHandleTwitterArticle: vi.fn(),
  mockHandleInstagramUrl: vi.fn(),
  mockHandlePdfUrl: vi.fn(),
}));

// task() returns its config so `classifyUrlTask.run(payload)` is the real run fn.
vi.mock("@trigger.dev/sdk", () => ({
  task: (config: unknown) => config,
  tasks: { trigger: mockTrigger },
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    storage: {
      from: () => ({ upload: mockUpload }),
    },
  }),
}));

vi.mock("../src/lib/db", () => ({
  default: {
    item: { update: mockItemUpdate, updateMany: mockItemUpdateMany },
    itemArticleDetails: { upsert: mockArticleUpsert },
    itemBookDetails: { upsert: vi.fn() },
    itemProductDetails: { upsert: vi.fn() },
    $transaction: async (fn: (tx: unknown) => unknown) =>
      fn({ item: { update: mockItemUpdate } }),
  },
}));

vi.mock("../src/lib/http/safe-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/http/safe-fetch")>()),
  safeFetch: mockSafeFetch,
}));

vi.mock("../src/lib/items/mark-processing-active", () => ({
  markProcessingActive: mockMarkProcessingActive,
}));

vi.mock("./reclaim-item-storage", () => ({
  reclaimReplacedStorage: mockReclaim,
  deleteReplacedFiles: mockDeleteReplaced,
}));

vi.mock("../src/lib/item-details", () => ({
  pruneStaleItemDetails: mockPruneStaleDetails,
}));

const mockAlert = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/items/failure-alert", () => ({
  alertAdminsOfItemFailure: mockAlert,
}));

vi.mock("../src/lib/posthog-server", () => ({
  captureServerException: vi.fn(),
}));

vi.mock("../src/lib/ai/generate-tags-from-content", () => ({
  truncateToTokenLimit: (text: string) => text,
}));

vi.mock("../src/lib/ai-costs/record-ai-usage", () => ({
  recordAiUsage: vi.fn(),
}));

vi.mock("../src/lib/image-analysis/openai-product-image-filter", () => ({
  selectProductImagesWithLLM: vi.fn(),
}));

vi.mock("./handle-video-url", () => ({ handleVideoUrl: mockHandleVideoUrl }));
vi.mock("./handle-twitter-url", () => ({
  handleTwitterUrl: mockHandleTwitterUrl,
}));
vi.mock("./handle-twitter-article", () => ({
  handleTwitterArticle: mockHandleTwitterArticle,
}));
vi.mock("./handle-instagram-url", () => ({
  handleInstagramUrl: mockHandleInstagramUrl,
}));
vi.mock("./handle-pdf-url", () => ({ handlePdfUrl: mockHandlePdfUrl }));
vi.mock("../src/lib/rooms/auto-book-rooms", () => ({
  ensureBookRooms: vi.fn(),
}));

import { FetchError } from "../src/lib/items/processing-error";
import { classifyUrlTask } from "./classify-url";

// A real, metadata-less long-form essay (same fixture the article classifier
// tests use) — proven to classify as "article" via the prose fingerprint and to
// yield Readability content.
const ARTICLE_HTML = readFileSync(
  join(__dirname, "../src/lib/__fixtures__/article-paulgraham-essay.html"),
  "utf-8",
);
const ARTICLE_URL = "https://paulgraham.com/kids.html";

type TaskWithHooks = {
  run: (payload: Record<string, unknown>) => Promise<unknown>;
  catchError: (params: { error: unknown }) => unknown;
  onFailure: (params: { payload: object; error: unknown }) => Promise<void>;
};
const hooks = classifyUrlTask as unknown as TaskWithHooks;
const run = (payload: Record<string, unknown>) => hooks.run(payload);

function htmlResponse(url: string, opts?: { method?: string }) {
  const headers = {
    get: (k: string) => (k === "content-type" ? "text/html" : null),
  };
  if (opts?.method === "HEAD") return { ok: true, headers, url };
  return { ok: true, headers, url, text: async () => ARTICLE_HTML };
}

// Smallest valid PNG (1×1) — image-size must parse the favicon bytes, so a real
// image header is required, not arbitrary bytes.
const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function imageResponse(url: string, contentType = "image/png", body = PNG_1x1) {
  const headers = {
    get: (k: string) => (k === "content-type" ? contentType : null),
  };
  return {
    ok: true,
    headers,
    url,
    arrayBuffer: async () => body,
  };
}

// A plain webpage (no og:image) that declares a favicon — reaches the favicon
// re-host branch because there's no cover to show.
const FAVICON_PAGE_URL = "https://example.com/page";
const FAVICON_PAGE_HTML =
  '<html><head><link rel="icon" href="/fav.png"></head><body>just some plain text, not an article</body></html>';

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  mockMarkProcessingActive.mockResolvedValue(undefined);
  mockUpload.mockResolvedValue({ error: null });
  mockItemUpdate.mockResolvedValue({});
  mockArticleUpsert.mockResolvedValue({});
  mockTrigger.mockResolvedValue({ id: "run_1" });
  mockReclaim.mockResolvedValue([]);
  mockDeleteReplaced.mockResolvedValue(undefined);
  mockPruneStaleDetails.mockResolvedValue(undefined);
  mockHandleVideoUrl.mockResolvedValue({
    success: true,
    itemId: "item_1",
    kind: "video",
  });
  mockHandlePdfUrl.mockResolvedValue({
    success: true,
    itemId: "item_1",
    kind: "document",
  });
});

describe("classifyUrlTask — extension-provided rendered HTML", () => {
  it("classifies from provided HTML without any server-side fetch", async () => {
    await run({
      itemId: "item_1",
      userId: "user_1",
      url: ARTICLE_URL,
      html: ARTICLE_HTML,
    });

    // The whole point: the page DOM isn't re-fetched when the client already
    // captured it (favicon re-hosting may still fetch its own small URL).
    expect(mockSafeFetch).not.toHaveBeenCalledWith(
      ARTICLE_URL,
      expect.anything(),
    );
    // Persisted as an article, derived from the provided HTML.
    expect(mockItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "article" }),
      }),
    );
    // Article body extracted and stored.
    expect(mockArticleUpsert).toHaveBeenCalledTimes(1);
    const upsertArg = mockArticleUpsert.mock.calls[0][0];
    expect(typeof upsertArg.create.content).toBe("string");
    expect(upsertArg.create.content.length).toBeGreaterThan(0);
  });

  it("lets URL-based kind detection win over provided HTML (video)", async () => {
    await run({
      itemId: "item_1",
      userId: "user_1",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      html: ARTICLE_HTML,
    });

    // A YouTube URL routes to the video handler and ignores the captured HTML.
    expect(mockHandleVideoUrl).toHaveBeenCalledTimes(1);
    expect(mockSafeFetch).not.toHaveBeenCalled();
    expect(mockItemUpdate).not.toHaveBeenCalled();
    expect(mockArticleUpsert).not.toHaveBeenCalled();
  });

  it("falls back to a server-side fetch when no HTML is provided", async () => {
    mockSafeFetch.mockImplementation(async (url: string, opts?: unknown) =>
      htmlResponse(url, opts as { method?: string } | undefined),
    );

    await run({ itemId: "item_1", userId: "user_1", url: ARTICLE_URL });

    // Without a capture, the page is fetched server-side (unregressed behavior).
    expect(mockSafeFetch).toHaveBeenCalled();
    expect(mockItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "article" }),
      }),
    );
  });

  it("treats non-article provided HTML as a webpage without throwing", async () => {
    await expect(
      run({
        itemId: "item_1",
        userId: "user_1",
        url: "https://example.com/page",
        html: "<html><body>just some plain text, not an article</body></html>",
      }),
    ).resolves.toBeDefined();

    // Page DOM not re-fetched; a favicon fetch to its own URL is allowed.
    expect(mockSafeFetch).not.toHaveBeenCalledWith(
      "https://example.com/page",
      expect.anything(),
    );
    expect(mockItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "webpage" }),
      }),
    );
    expect(mockArticleUpsert).not.toHaveBeenCalled();
  });
});

describe("classifyUrlTask — favicon re-hosting", () => {
  it("stores a re-hosted favicon for a webpage with no cover", async () => {
    // Only the favicon is fetched (page DOM is provided); return an image.
    mockSafeFetch.mockResolvedValue(
      imageResponse("https://example.com/fav.png"),
    );

    await run({
      itemId: "item_1",
      userId: "user_1",
      url: FAVICON_PAGE_URL,
      html: FAVICON_PAGE_HTML,
    });

    const { data } = mockItemUpdate.mock.calls[0][0];
    expect(data.kind).toBe("webpage");
    expect(typeof data.faviconFileKey).toBe("string");
    expect(data.faviconFileKey).toMatch(/^user_1\//);
  });

  it("leaves faviconFileKey null when the favicon isn't a usable image", async () => {
    // Favicon URL responds with HTML, not an image — must skip, not fail.
    mockSafeFetch.mockResolvedValue(
      htmlResponse("https://example.com/fav.png"),
    );

    await expect(
      run({
        itemId: "item_1",
        userId: "user_1",
        url: FAVICON_PAGE_URL,
        html: FAVICON_PAGE_HTML,
      }),
    ).resolves.toBeDefined();

    const { data } = mockItemUpdate.mock.calls[0][0];
    expect(data.kind).toBe("webpage");
    expect(data.faviconFileKey).toBeNull();
  });

  it("never stores an SVG favicon, even one image-size can parse", async () => {
    // SVG is active content if served same-origin, and storage rejects it
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>',
    );
    mockSafeFetch.mockResolvedValue(
      imageResponse("https://example.com/fav.svg", "image/svg+xml", svg),
    );

    await run({
      itemId: "item_1",
      userId: "user_1",
      url: FAVICON_PAGE_URL,
      html: FAVICON_PAGE_HTML,
    });

    const { data } = mockItemUpdate.mock.calls[0][0];
    expect(data.faviconFileKey).toBeNull();
    expect(mockUpload).not.toHaveBeenCalled();
  });
});

describe("classifyUrlTask — PDFs", () => {
  const PDF_URL = "https://example.com/papers/report.pdf";

  function typedResponse(
    url: string,
    contentType: string | null,
    extra: Record<string, unknown> = {},
  ) {
    return {
      ok: true,
      url,
      headers: {
        get: (k: string) => (k === "content-type" ? contentType : null),
      },
      text: async () => ARTICLE_HTML,
      ...extra,
    };
  }

  const pdfHandled = (url: string) =>
    expect(mockHandlePdfUrl).toHaveBeenCalledWith({
      itemId: "item_1",
      userId: "user_1",
      url,
      supabase: expect.anything(),
    });

  it("hands a URL served as application/pdf to the PDF handler", async () => {
    const url = "https://example.com/download?id=7";
    mockSafeFetch.mockResolvedValue(typedResponse(url, "application/pdf"));
    await run({ itemId: "item_1", userId: "user_1", url });
    pdfHandled(url);
    // Decided from HEAD: the body is never fetched as a page
    expect(mockSafeFetch).toHaveBeenCalledTimes(1);
    expect(mockItemUpdate).not.toHaveBeenCalled();
  });

  it("catches a PDF on the GET when the server doesn't answer HEAD", async () => {
    const cancel = vi.fn();
    const text = vi.fn();
    mockSafeFetch.mockImplementation(async (url: string, opts?: unknown) => {
      if ((opts as { method?: string } | undefined)?.method === "HEAD") {
        throw new Error("HEAD not allowed");
      }
      return typedResponse(url, "application/pdf", { body: { cancel }, text });
    });
    const url = "https://example.com/download?id=7";
    await run({ itemId: "item_1", userId: "user_1", url });
    pdfHandled(url);
    expect(cancel).toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
  });

  it("fetches the PDF when the extension captured the browser's PDF viewer", async () => {
    // Not a .pdf path: the viewer is recognised from the captured DOM alone
    const url = "https://example.com/view?doc=7";
    mockSafeFetch.mockResolvedValue(typedResponse(url, "application/pdf"));
    await run({
      itemId: "item_1",
      userId: "user_1",
      url,
      html: '<html><head></head><body><embed type="application/pdf" src="about:blank"></body></html>',
    });
    pdfHandled(url);
    expect(mockItemUpdate).not.toHaveBeenCalled();
  });

  it("keeps a real page captured at a .pdf path rather than refetching it", async () => {
    await run({
      itemId: "item_1",
      userId: "user_1",
      url: PDF_URL,
      html: ARTICLE_HTML,
    });
    expect(mockHandlePdfUrl).not.toHaveBeenCalled();
    expect(mockSafeFetch).not.toHaveBeenCalledWith(PDF_URL, expect.anything());
    expect(mockItemUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "article" }),
      }),
    );
  });

  it("treats a .pdf path served as HTML as a page", async () => {
    mockSafeFetch.mockImplementation(async (url: string, opts?: unknown) =>
      htmlResponse(url, opts as { method?: string } | undefined),
    );
    await run({ itemId: "item_1", userId: "user_1", url: PDF_URL });
    expect(mockHandlePdfUrl).not.toHaveBeenCalled();
    expect(mockItemUpdate).toHaveBeenCalled();
  });
});

describe("classifyUrlTask — book and product enrichment", () => {
  const productHtml = (image: string) =>
    `<html><head><meta property="og:title" content="Trail Runner"><meta property="og:description" content="Lightweight trail shoe">${image}</head><body></body></html>`;

  it("enriches a product with a cover once, through the cover analysis, blending its text", async () => {
    mockSafeFetch.mockResolvedValue(
      imageResponse("https://shop.example.com/shoe.png"),
    );

    await run({
      itemId: "item_1",
      userId: "user_1",
      url: "https://shop.example.com/p/trail-runner",
      forcedKind: "product",
      html: productHtml(
        '<meta property="og:image" content="https://shop.example.com/shoe.png">',
      ),
    });

    // A second, text-only enrich would race the cover pass for tags + vector
    expect(mockTrigger).toHaveBeenCalledTimes(1);
    const [taskId, payload] = mockTrigger.mock.calls[0];
    expect(taskId).toBe("analyze-image");
    expect(payload.fileKey).toMatch(/^user_1\//);
    expect(payload.extraSourceText).toContain("Trail Runner");
    expect(payload.extraSourceText).toContain("Lightweight trail shoe");
  });

  it("enriches a book without a cover from its text alone", async () => {
    await run({
      itemId: "item_1",
      userId: "user_1",
      url: "https://books.example.com/dune",
      forcedKind: "book",
      html: '<html><head><meta property="og:title" content="Dune"></head><body></body></html>',
    });

    expect(mockTrigger).toHaveBeenCalledTimes(1);
    const [taskId, payload] = mockTrigger.mock.calls[0];
    expect(taskId).toBe("enrich-item");
    expect(payload.sourceText).toContain("Dune");
  });
});

describe("classifyUrlTask — failures", () => {
  const notFound = { ok: false, status: 404, headers: { get: () => null } };

  it("leaves the item processing when an attempt fails, for Trigger's retry", async () => {
    mockSafeFetch.mockResolvedValue(notFound);

    await expect(
      run({ itemId: "item_1", userId: "user_1", url: ARTICLE_URL }),
    ).rejects.toThrow("Failed to fetch URL: 404");

    expect(mockItemUpdate).not.toHaveBeenCalled();
    expect(mockItemUpdateMany).not.toHaveBeenCalled();
  });

  it("doesn't retry a source that answered 403 or 404, but retries a 503", () => {
    expect(hooks.catchError({ error: new FetchError(404) })).toEqual({
      skipRetrying: true,
    });
    expect(hooks.catchError({ error: new FetchError(403) })).toEqual({
      skipRetrying: true,
    });
    expect(hooks.catchError({ error: new FetchError(503) })).toBeUndefined();
  });

  it("marks the item failed with its reason once no retry is left", async () => {
    mockItemUpdateMany.mockResolvedValue({ count: 1 });
    await hooks.onFailure({
      payload: { itemId: "item_1", userId: "user_1", url: ARTICLE_URL },
      error: new FetchError(404),
    });

    expect(mockItemUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "item_1",
        userId: "user_1",
        processingStatus: { not: "completed" },
      },
      data: { processingStatus: "failed", processingError: "source_not_found" },
    });
    // A dead link is the source's doing; the alert decides to stay quiet
    expect(mockAlert).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "source_not_found" }),
    );
  });

  it("doesn't alert when the item had already completed", async () => {
    mockItemUpdateMany.mockResolvedValue({ count: 0 });
    mockAlert.mockClear();
    await hooks.onFailure({
      payload: { itemId: "item_1", userId: "user_1", url: ARTICLE_URL },
      error: new Error("boom"),
    });
    expect(mockAlert).not.toHaveBeenCalled();
  });
});
