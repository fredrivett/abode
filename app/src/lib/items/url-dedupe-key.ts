import { createHash } from "node:crypto";

// Query params that only say how someone reached a page, never which page it is
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "yclid",
  "twclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
  "ref_src",
  "ref_url",
]);

// Share-link noise added by specific sites (e.g. X's `?s=20&t=…`)
// (a Map, so a host named e.g. `constructor` can't hit an Object prototype key)
const HOST_TRACKING_PARAMS = new Map([
  ["x.com", new Set(["s", "t"])],
  ["twitter.com", new Set(["s", "t"])],
  ["youtube.com", new Set(["si", "feature", "pp"])],
  ["youtu.be", new Set(["si", "feature"])],
  ["open.spotify.com", new Set(["si"])],
  ["instagram.com", new Set(["igsh"])],
]);

/**
 * The key two saves of the same link share, so a re-save can be spotted.
 *
 * Ignores what doesn't change the page: the scheme, `www.`, a trailing slash,
 * tracking params (`utm_*` and known click ids), query param order, and the
 * `#fragment` — except a `#/` or `#!` route, which addresses a page in a
 * single-page app. Returns null for anything that isn't an http(s) URL.
 *
 * The key is a SHA-256 hex digest of the normalised URL, so it's a fixed size:
 * an indexed raw URL would fail to save past Postgres's B-tree entry limit.
 */
export function urlDedupeKey(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const host = parsed.host.replace(/^www\./, "");
  const hostNoise = HOST_TRACKING_PARAMS.get(
    parsed.hostname.replace(/^www\./, ""),
  );
  const params = [...parsed.searchParams]
    .filter(([name]) => {
      const lower = name.toLowerCase();
      return (
        !lower.startsWith("utm_") &&
        !TRACKING_PARAMS.has(lower) &&
        !hostNoise?.has(lower)
      );
    })
    .sort(([a, av], [b, bv]) =>
      a === b ? av.localeCompare(bv) : a < b ? -1 : 1,
    );
  const query = new URLSearchParams(params).toString();

  // Only one trailing slash: `/a//` is a different path from `/a`
  const path = parsed.pathname.replace(/\/$/, "");
  const route = /^#[/!]/.test(parsed.hash) ? parsed.hash : "";

  const normalised = `${host}${path}${query ? `?${query}` : ""}${route}`;
  return createHash("sha256").update(normalised).digest("hex");
}
