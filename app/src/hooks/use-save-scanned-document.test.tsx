import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinishedScanPage } from "@/lib/scanner/pages";

const m = vi.hoisted(() => ({
  push: vi.fn(),
  pathname: "/dashboard",
  post: vi.fn(),
  getUser: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  reveal: vi.fn(),
  note: vi.fn(),
  preview: vi.fn(),
  isDailyLimitError: vi.fn(),
  capture: vi.fn(),
  markComplete: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: m.push }),
  usePathname: () => m.pathname,
}));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  api: { post: m.post },
  isDailyLimitError: m.isDailyLimitError,
}));
vi.mock("posthog-js", () => ({ default: { captureException: m.capture } }));
vi.mock("@/stores/milestone-store", () => ({
  useMilestoneStore: { getState: () => ({ markComplete: m.markComplete }) },
}));
vi.mock("@/lib/api-hooks", () => ({
  useRevealCreatedItem: () => m.reveal,
  useNoteIfHiddenFromHome: () => m.note,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: m.getUser },
    storage: { from: () => ({ upload: m.upload, remove: m.remove }) },
  }),
}));
vi.mock("@/lib/image-preview", () => ({ getImagePreview: m.preview }));
vi.mock("sonner", () => ({ toast: { success: m.success, error: m.error } }));
vi.mock("@/lib/logger.client", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn() }),
}));

import { ApiClientError } from "@/lib/api-client";
import { useSaveScannedDocument } from "./use-save-scanned-document";

const USER = "user-1";

const page = (overrides: Partial<FinishedScanPage> = {}): FinishedScanPage => ({
  image: new Blob(["scan"], { type: "image/jpeg" }),
  original: new Blob(["colour!"], { type: "image/jpeg" }),
  filter: "bw",
  width: 1700,
  height: 2400,
  ...overrides,
});

async function* stream(pages: FinishedScanPage[]) {
  for (const page of pages) yield page;
}

function save(pages: FinishedScanPage[] | AsyncIterable<FinishedScanPage>) {
  const { result } = renderHook(() => useSaveScannedDocument());
  const iterable = Array.isArray(pages) ? stream(pages) : pages;
  return result.current(iterable, {
    pageCount: Array.isArray(pages) ? pages.length : 2,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.pathname = "/dashboard";
  m.getUser.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  m.upload.mockResolvedValue({ error: null });
  m.remove.mockResolvedValue({ error: null });
  m.post.mockResolvedValue({ id: "item-1" });
  m.preview.mockResolvedValue({ blurDataUrl: "data:image/png;base64,b" });
  m.isDailyLimitError.mockReturnValue(false);
});

describe("useSaveScannedDocument", () => {
  it("uploads each page and its original into the user's folder, then saves the document", async () => {
    await expect(
      save([page(), page({ filter: "original", original: null })]),
    ).resolves.toBe(true);

    // Page 1: scan + original; page 2 is colour, so one file serves both
    expect(m.upload).toHaveBeenCalledTimes(3);
    for (const [key, , options] of m.upload.mock.calls) {
      expect(key).toMatch(new RegExp(`^${USER}/.+\\.jpg$`));
      expect(options).toEqual({ contentType: "image/jpeg", upsert: false });
    }

    const [url, body] = m.post.mock.calls[0];
    expect(url).toBe("/api/v1/items/documents");
    expect(body.blurDataUrl).toBe("data:image/png;base64,b");
    expect(body.pages).toHaveLength(2);
    expect(body.pages[0]).toMatchObject({
      filter: "bw",
      width: 1700,
      height: 2400,
      size: 4 + 7,
    });
    expect(body.pages[0].fileKey).not.toBe(body.pages[0].originalFileKey);
    expect(body.pages[1].originalFileKey).toBe(body.pages[1].fileKey);
    expect(m.success).toHaveBeenCalledWith("Document saved (2 pages)", {
      id: "saved-item-item-1",
      action: expect.objectContaining({ label: "View" }),
    });
    expect(m.reveal).toHaveBeenCalledWith("item-1");
    expect(m.markComplete).toHaveBeenCalledWith("scan_first_document");
  });

  it("uploads each page as it's rendered, before the next is rendered", async () => {
    const events: string[] = [];
    m.upload.mockImplementation(async () => {
      events.push("upload");
      return { error: null };
    });
    async function* rendering() {
      events.push("render 1");
      yield page({ original: null });
      events.push("render 2");
      yield page({ original: null });
    }
    await save(rendering());
    expect(events).toEqual(["render 1", "upload", "render 2", "upload"]);
  });

  it("removes the uploads when the API rejects the document", async () => {
    m.post.mockRejectedValue(
      new ApiClientError({ message: "Internal server error", status: 500 }),
    );
    await expect(save([page()])).resolves.toBe(false);
    expect(m.remove).toHaveBeenCalledWith(
      m.upload.mock.calls.map(([key]) => key),
    );
    expect(m.markComplete).not.toHaveBeenCalled();
    expect(m.error).toHaveBeenCalledWith(
      "Couldn't save the document. Please try again.",
    );
  });

  it("keeps the files when the save's outcome is unknown (e.g. connection dropped)", async () => {
    m.post.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(save([page()])).resolves.toBe(false);
    expect(m.remove).not.toHaveBeenCalled();
    expect(m.error).toHaveBeenCalledWith(
      expect.stringMatching(/Couldn't confirm the document saved/),
    );
  });

  it("removes what was uploaded when rendering a later page fails", async () => {
    async function* rendering() {
      yield page({ original: null });
      throw new Error("render failed");
    }
    await expect(save(rendering())).resolves.toBe(false);
    expect(m.remove).toHaveBeenCalledWith([m.upload.mock.calls[0][0]]);
    expect(m.post).not.toHaveBeenCalled();
  });

  it("reports when the uploads of an unsaved document can't be removed", async () => {
    m.post.mockRejectedValue(
      new ApiClientError({ message: "Bad request", status: 400 }),
    );
    m.remove.mockResolvedValue({ error: new Error("storage down") });
    await save([page()]);
    expect(m.capture).toHaveBeenCalledWith(expect.any(Error));
  });

  it("removes what was uploaded when a later upload fails", async () => {
    m.upload
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: new Error("quota") });
    await expect(save([page()])).resolves.toBe(false);
    expect(m.remove).toHaveBeenCalledWith([m.upload.mock.calls[0][0]]);
    expect(m.post).not.toHaveBeenCalled();
  });

  it("explains the daily limit when it's reached", async () => {
    m.post.mockRejectedValue(
      new ApiClientError({ message: "limit", status: 429 }),
    );
    m.isDailyLimitError.mockReturnValue(true);
    await save([page()]);
    expect(m.error).toHaveBeenCalledWith(expect.stringMatching(/daily limit/i));
  });

  it("still saves when the blur placeholder can't be made", async () => {
    m.preview.mockRejectedValue(new Error("decode"));
    await expect(save([page()])).resolves.toBe(true);
    expect(m.post.mock.calls[0][1].blurDataUrl).toBeUndefined();
  });

  it("takes you to the dashboard when saved from elsewhere", async () => {
    m.pathname = "/rooms/abc";
    await save([page()]);
    expect(m.push).toHaveBeenCalledWith("/dashboard");
    // Home opens without the reveal, so this says if home hides the scan
    expect(m.note).toHaveBeenCalledWith("item-1");
    expect(m.reveal).not.toHaveBeenCalled();
  });

  it("requires a signed-in user", async () => {
    m.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(save([page()])).resolves.toBe(false);
    expect(m.upload).not.toHaveBeenCalled();
  });
});
