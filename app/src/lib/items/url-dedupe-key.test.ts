import { describe, expect, it } from "vitest";
import { urlDedupeKey } from "./url-dedupe-key";

const same = (a: string, b: string) =>
  expect(urlDedupeKey(a)).toBe(urlDedupeKey(b));
const different = (a: string, b: string) =>
  expect(urlDedupeKey(a)).not.toBe(urlDedupeKey(b));

describe("urlDedupeKey", () => {
  it("ignores scheme, www, host case and a trailing slash", () => {
    same("http://example.com/blog/post", "https://www.Example.com/blog/post/");
    same("https://example.com/", "https://example.com");
    // Only one slash: a doubled one is a different path
    different("https://example.com/blog//", "https://example.com/blog");
  });

  it("is a fixed-size digest, however long the URL", () => {
    const long = `https://example.com/p?q=${"x".repeat(10_000)}`;
    expect(urlDedupeKey(long)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("handles hosts named like Object prototype keys", () => {
    expect(urlDedupeKey("https://constructor/a?s=1")).toMatch(/^[0-9a-f]{64}$/);
    different("https://constructor/a?s=1", "https://constructor/a");
  });

  it("drops tracking params but keeps the ones that pick the page", () => {
    same(
      "https://example.com/p?id=7&utm_source=x&UTM_Medium=y&fbclid=abc",
      "https://example.com/p?id=7",
    );
    different("https://example.com/p?id=7", "https://example.com/p?id=8");
    different("https://example.com/p?id=7", "https://example.com/p");
  });

  it("ignores param order", () => {
    same("https://example.com/s?b=2&a=1", "https://example.com/s?a=1&b=2");
  });

  it("drops site-specific share noise only on that site", () => {
    same(
      "https://x.com/user/status/123?s=20&t=abcdef",
      "https://x.com/user/status/123",
    );
    same(
      "https://www.youtube.com/watch?v=abc&si=share123",
      "https://youtube.com/watch?v=abc",
    );
    // A YouTube timestamp is a different moment, and `s` means something elsewhere
    different(
      "https://youtube.com/watch?v=abc&t=30",
      "https://youtube.com/watch?v=abc",
    );
    different(
      "https://example.com/search?s=shoes",
      "https://example.com/search",
    );
  });

  it("drops an anchor but keeps a single-page-app route", () => {
    same("https://example.com/doc#section-2", "https://example.com/doc");
    different(
      "https://example.com/app#/inbox",
      "https://example.com/app#/sent",
    );
    different("https://example.com/app#!/a", "https://example.com/app");
  });

  it("keeps path case and ports", () => {
    different("https://example.com/Readme", "https://example.com/readme");
    different("https://example.com:8080/a", "https://example.com/a");
  });

  it("returns null for anything that isn't an http(s) URL", () => {
    expect(urlDedupeKey("not a url")).toBeNull();
    expect(urlDedupeKey("mailto:a@example.com")).toBeNull();
  });
});
