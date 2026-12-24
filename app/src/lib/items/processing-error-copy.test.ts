import type { ProcessingErrorReason } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { getProcessingErrorCopy } from "./processing-error-copy";

const ALL_REASONS: ProcessingErrorReason[] = [
  "source_blocked",
  "source_not_found",
  "source_unreachable",
  "unsupported_content",
  "file_unreadable",
  "document_too_long",
  "analysis_blocked",
  "unknown",
];

describe("getProcessingErrorCopy", () => {
  it("returns copy for every reason code", () => {
    for (const reason of ALL_REASONS) {
      const copy = getProcessingErrorCopy(reason);
      expect(copy.message.length).toBeGreaterThan(0);
      expect(typeof copy.retryable).toBe("boolean");
    }
  });

  it("defaults to the generic message for null/undefined", () => {
    const fallback = getProcessingErrorCopy(undefined);
    expect(fallback).toEqual(getProcessingErrorCopy("unknown"));
    expect(getProcessingErrorCopy(null)).toEqual(fallback);
  });

  it("marks blocked/not-found/unsupported as non-retryable", () => {
    expect(getProcessingErrorCopy("source_blocked").retryable).toBe(false);
    expect(getProcessingErrorCopy("source_not_found").retryable).toBe(false);
    expect(getProcessingErrorCopy("unsupported_content").retryable).toBe(false);
  });

  it("marks unreadable and over-long files as non-retryable", () => {
    expect(getProcessingErrorCopy("file_unreadable").retryable).toBe(false);
    expect(getProcessingErrorCopy("document_too_long").retryable).toBe(false);
  });

  it("says what stopped a blocked analysis, without offering a retry", () => {
    const copy = getProcessingErrorCopy("analysis_blocked");
    expect(copy.retryable).toBe(false);
    expect(copy.message).not.toBe(getProcessingErrorCopy("unknown").message);
    expect(copy.message).toContain("image");
  });

  it("marks unreachable/unknown as retryable", () => {
    expect(getProcessingErrorCopy("source_unreachable").retryable).toBe(true);
    expect(getProcessingErrorCopy("unknown").retryable).toBe(true);
  });
});
