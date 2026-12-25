import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  mockItemFind,
  mockBookUpsert,
  mockLookupBook,
  mockIdentifyProduct,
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
  mockItemFind: vi.fn(),
  mockBookUpsert: vi.fn(),
  mockLookupBook: vi.fn(),
  mockIdentifyProduct: vi.fn(),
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
    item: {
      update: mockItemUpdate,
      updateMany: mockItemUpdateMany,
      findUniqueOrThrow: mockItemFind,
    },
    itemArticleDetails: { upsert: mockArticleUpsert },
    itemBookDetails: { upsert: mockBookUpsert },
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

vi.mock("../src/lib/posthog-server", () => ({
  captureServerException: vi.fn(),
  getPostHogClient: () => null,
}));

vi.mock("../src/lib/books/open-library", () => ({
  lookupOpenLibraryBook: mockLookupBook,
}));

vi.mock("../src/lib/image-analysis/openai-vision", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/lib/image-analysis/openai-vision")
  >()),
  identifyProductFromImage: mockIdentifyProduct,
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

describe("classifyUrlTask — Amazon blocks the page", () => {
  const SHORT_LINK = "https://amzn.eu/d/abc123";
  const BOOK_PAGE = "https://www.amazon.co.uk/dp/1847940323?ref=share";
  const KINDLE_PAGE =
    "https://www.amazon.co.uk/Switch-change-things-ebook/dp/B005TKD512";
  const MUG_PAGE = "https://www.amazon.co.uk/dp/B09XS7JWHH";

  // Amazon's answer for an ASIN it has no image for
  const PLACEHOLDER = imageResponse("placeholder", "image/gif");
  // A 2×3 PNG header is all image-size reads
  const COVER_BYTES = Buffer.from(PNG_1x1);
  COVER_BYTES.writeUInt32BE(2, 16);
  COVER_BYTES.writeUInt32BE(3, 20);

  /** Every page request lands on `page` and is refused with `status` */
  function amazonBlocks({
    page,
    status = 503,
    image = imageResponse("cover", "image/png", COVER_BYTES),
  }: {
    page: string;
    status?: number;
    image?: ReturnType<typeof imageResponse>;
  }) {
    mockSafeFetch.mockImplementation(async (url: string) =>
      url.includes("ssl-images-amazon.com/images/P/")
        ? image
        : {
            ok: status < 300,
            status,
            url: page,
            headers: { get: () => "text/html" },
            text: async () => "<html><body>challenge</body></html>",
          },
    );
  }

  const save = (extra: object = {}) =>
    run({ itemId: "item_1", userId: "user_1", url: SHORT_LINK, ...extra });
  const savedItem = () => mockItemUpdate.mock.calls[0][0].data;
  const savedBook = () => mockBookUpsert.mock.calls[0][0].create;

  beforeEach(() => {
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    mockItemFind.mockResolvedValue({
      processingStatus: "processing",
      title: null,
      description: null,
      coverFileKey: null,
    });
    mockLookupBook.mockResolvedValue(null);
    mockIdentifyProduct.mockResolvedValue({
      product: { title: "Read Off The Cover", authors: ["Cover Author"] },
      usage: { promptTokens: 1, completionTokens: 1 },
      model: "gpt-4o-mini",
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("saves a print book from its cover and Open Library", async () => {
    amazonBlocks({ page: BOOK_PAGE });
    mockLookupBook.mockResolvedValue({
      title: "Switch",
      authors: ["Chip Heath", "Dan Heath"],
      publisher: "Random House",
      publishedAt: null,
      pageCount: 320,
    });

    await save();

    expect(mockLookupBook).toHaveBeenCalledWith("1847940323");
    expect(savedItem()).toMatchObject({ kind: "book", title: "Switch" });
    expect(savedItem().coverFileKey).toMatch(/^user_1\//);
    expect(savedBook()).toMatchObject({
      authors: ["Chip Heath", "Dan Heath"],
      isbn: "1847940323",
      pageCount: 320,
      domain: "amazon.co.uk",
    });
    // Open Library named it, so there's nothing to pay OpenAI for
    expect(mockIdentifyProduct).not.toHaveBeenCalled();
  });

  it.each([
    ["has no record", () => mockLookupBook.mockResolvedValue(null)],
    ["is down", () => mockLookupBook.mockRejectedValue(new Error("503"))],
  ])("reads the cover when Open Library %s", async (_, arrange) => {
    amazonBlocks({ page: BOOK_PAGE });
    arrange();

    await save();

    expect(savedItem()).toMatchObject({
      kind: "book",
      title: "Read Off The Cover",
    });
    expect(savedBook().authors).toEqual(["Cover Author"]);
  });

  it("doesn't save a bot challenge as the page", async () => {
    amazonBlocks({ page: BOOK_PAGE, status: 202 });

    await save();

    expect(savedItem()).toMatchObject({
      kind: "book",
      title: "Read Off The Cover",
    });
  });

  it("titles a Kindle book from its link when the cover can't be read", async () => {
    amazonBlocks({ page: KINDLE_PAGE });
    mockIdentifyProduct.mockRejectedValue(new Error("no credits"));

    await save();

    expect(savedItem()).toMatchObject({
      kind: "book",
      title: "Switch change things",
    });
    expect(mockLookupBook).not.toHaveBeenCalled();
  });

  it("saves the cover alone when OpenAI isn't configured", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    amazonBlocks({ page: BOOK_PAGE });

    await save();

    expect(mockIdentifyProduct).not.toHaveBeenCalled();
    expect(savedItem()).toMatchObject({ kind: "book", title: null });
    expect(savedItem().coverFileKey).toMatch(/^user_1\//);
  });

  it("saves anything else as a product named from its image", async () => {
    amazonBlocks({ page: MUG_PAGE });
    mockIdentifyProduct.mockResolvedValue({
      product: { title: "Blue Mug", authors: [] },
      usage: { promptTokens: 1, completionTokens: 1 },
      model: "gpt-4o-mini",
    });

    await save();

    expect(savedItem()).toMatchObject({ kind: "product", title: "Blue Mug" });
    expect(savedItem().coverFileKey).toMatch(/^user_1\//);
  });

  it("changes the type of a saved item, keeping what it already knew", async () => {
    amazonBlocks({ page: MUG_PAGE });
    mockItemFind.mockResolvedValue({
      processingStatus: "processing",
      title: "Switch (Kindle)",
      description: "From the full page",
    });

    await save({ forcedKind: "book" });

    expect(savedItem()).toMatchObject({
      kind: "book",
      title: "Switch (Kindle)",
      description: "From the full page",
    });
  });

  it("changes the type of a titled item when Amazon has no image for it", async () => {
    amazonBlocks({ page: MUG_PAGE, image: PLACEHOLDER });
    mockItemFind.mockResolvedValue({
      processingStatus: "processing",
      title: "Switch (Kindle)",
      description: null,
      coverFileKey: null,
    });

    await save({ forcedKind: "book" });

    expect(savedItem()).toMatchObject({
      kind: "book",
      title: "Switch (Kindle)",
    });
  });

  it("keeps a saved cover rather than replacing it with nothing", async () => {
    amazonBlocks({ page: BOOK_PAGE, image: PLACEHOLDER });
    mockItemFind.mockResolvedValue({
      processingStatus: "processing",
      title: "Switch",
      description: null,
      coverFileKey: "user_1/cover.jpg",
    });

    await expect(save({ forcedKind: "product" })).rejects.toMatchObject({
      reason: "source_blocked",
    });
    expect(mockItemUpdate).not.toHaveBeenCalled();
    expect(mockDeleteReplaced).not.toHaveBeenCalled();
  });

  it.each([BOOK_PAGE, MUG_PAGE])(
    "retries when the image of %s can't be stored",
    async (page) => {
      amazonBlocks({ page });
      mockUpload.mockResolvedValue({ error: new Error("storage down") });

      const error = await save().catch((e: unknown) => e);

      expect(error).toMatchObject({ reason: "source_unreachable" });
      expect(hooks.catchError({ error })).toBeUndefined();
      expect(mockItemUpdate).not.toHaveBeenCalled();
      expect(mockDeleteReplaced).not.toHaveBeenCalled();
    },
  );

  it.each([BOOK_PAGE, MUG_PAGE])(
    "fetches the image of %s once",
    async (page) => {
      amazonBlocks({ page });

      await save();

      const imageFetches = mockSafeFetch.mock.calls.filter(([url]) =>
        url.includes("/images/P/"),
      );
      expect(imageFetches).toHaveLength(1);
      expect(savedItem().coverFileKey).toMatch(/^user_1\//);
    },
  );

  it("doesn't rewrite an already captured item on a background re-run", async () => {
    amazonBlocks({ page: BOOK_PAGE });
    mockItemFind.mockResolvedValue({
      processingStatus: "completed",
      title: "Switch",
      description: "From the full page",
    });

    await expect(save()).rejects.toMatchObject({ reason: "source_blocked" });
    expect(mockItemUpdate).not.toHaveBeenCalled();
  });

  it("fails as blocked, without a retry, when nothing identifies the product", async () => {
    // The 1×1 placeholder must not become the item's cover
    amazonBlocks({ page: MUG_PAGE, image: PLACEHOLDER });

    const error = await save().catch((e: unknown) => e);

    expect(error).toMatchObject({ reason: "source_blocked" });
    expect(hooks.catchError({ error })).toEqual({ skipRetrying: true });
    expect(mockItemUpdate).not.toHaveBeenCalled();
  });

  it("leaves a missing Amazon page and another site's 503 as they were", async () => {
    amazonBlocks({ page: BOOK_PAGE, status: 404 });
    await expect(save()).rejects.toMatchObject({ status: 404 });

    amazonBlocks({ page: "https://shop.example.com/dp/1847940323" });
    await expect(save()).rejects.toMatchObject({ status: 503 });
    expect(mockItemUpdate).not.toHaveBeenCalled();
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
  });
});
