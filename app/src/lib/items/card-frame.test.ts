import { describe, expect, it } from "vitest";
import type { Item } from "@/lib/types/item";
import { getCardFrame } from "./card-frame";

// Minimal items: getCardFrame only reads kind/source/meta/details/title
function item(fields: Record<string, unknown>): Item {
  return {
    id: "i",
    kind: null,
    sourceType: "upload",
    meta: null,
    title: null,
    ...fields,
  } as unknown as Item;
}

const CONTEXT = {
  columnWidth: 250,
  rootRemPx: 16,
  cardRootPx: 16,
  // Every character 8px wide: deterministic wrapping for the text estimators
  measure: (text: string) => text.length * 8,
};

const ratio = ({ width, height }: { width: number; height: number }) =>
  height / width;

describe("getCardFrame", () => {
  it("uses an image's dimensions, or 3:4 without them", () => {
    expect(
      getCardFrame(item({ meta: { width: 800, height: 600 } }), CONTEXT),
    ).toEqual({ width: 800, height: 600 });
    expect(getCardFrame(item({}), CONTEXT)).toEqual({ width: 3, height: 4 });
  });

  it("sizes a covered article as its cover band plus a caption", () => {
    const covered = getCardFrame(
      item({
        kind: "article",
        title: "Title",
        coverFileKey: "u/cover.jpg",
        meta: { coverWidth: 1000, coverHeight: 1000 },
      }),
      CONTEXT,
    );
    // Square cover alone would be 1:1; the caption makes it taller
    expect(ratio(covered)).toBeGreaterThan(1);
    // A hidden cover falls back to the (much shorter) text card
    const hidden = getCardFrame(
      item({
        kind: "webpage",
        title: "Title",
        coverFileKey: "u/cover.jpg",
        coverHidden: true,
        meta: { coverWidth: 1000, coverHeight: 1000 },
      }),
      CONTEXT,
    );
    expect(ratio(hidden)).toBeLessThan(ratio(covered));
  });

  it("sizes an untitled article for the rendered fallback name", () => {
    expect(getCardFrame(item({ kind: "article" }), CONTEXT)).toEqual(
      getCardFrame(item({ kind: "article", title: "Untitled" }), CONTEXT),
    );
  });

  it("grows a coverless article with its teaser", () => {
    const bare = getCardFrame(
      item({ kind: "article", title: "Title" }),
      CONTEXT,
    );
    const withTeaser = getCardFrame(
      item({
        kind: "article",
        title: "Title",
        description:
          "A publisher description long enough to wrap across a few lines of the card.",
      }),
      CONTEXT,
    );
    expect(ratio(withTeaser)).toBeGreaterThan(ratio(bare));
  });

  it("uses a video's thumbnail dimensions, or 16:9", () => {
    expect(
      getCardFrame(
        item({ kind: "video", meta: { width: 9, height: 16 } }),
        CONTEXT,
      ),
    ).toEqual({ width: 9, height: 16 });
    expect(getCardFrame(item({ kind: "video" }), CONTEXT)).toEqual({
      width: 16,
      height: 9,
    });
  });

  it("uses a tweet's cover media, then its link card, then its text", () => {
    const media = [
      { width: 10, height: 20 },
      { width: 30, height: 40 },
    ];
    expect(
      getCardFrame(
        item({
          kind: "twitter",
          twitterDetails: { media, coverMediaIndex: 1 },
        }),
        CONTEXT,
      ),
    ).toEqual({ width: 30, height: 40 });
    expect(
      getCardFrame(
        item({
          kind: "twitter",
          twitterDetails: { card: { imageUrl: "https://example.com/c.png" } },
        }),
        CONTEXT,
      ),
    ).toEqual({ width: 16, height: 9 });

    const short = getCardFrame(
      item({ kind: "twitter", twitterDetails: { text: "hi" } }),
      CONTEXT,
    );
    const long = getCardFrame(
      item({ kind: "twitter", twitterDetails: { text: "word ".repeat(80) } }),
      CONTEXT,
    );
    expect(ratio(long)).toBeGreaterThan(ratio(short));
  });

  it("sizes a media-less X Article like the article card it renders as", () => {
    const tweet = (
      card: Record<string, unknown>,
      authorName = "Nadia Builds",
    ) =>
      item({
        kind: "twitter",
        twitterDetails: {
          authorName,
          authorUsername: "nadiabuilds",
          text: "Do the maths.",
          media: null,
          card: {
            type: "article",
            title: "What a year of composting taught me",
            description:
              "Twelve months ago I started a compost heap with no idea what I was doing.",
            url: "https://x.com/i/article/1",
            ...card,
          },
        },
      });
    const article = (
      fields: Record<string, unknown>,
      author = "Nadia Builds",
    ) =>
      item({
        title: "What a year of composting taught me",
        articleDetails: { author },
        ...fields,
      });

    // Cover: a default-shaped cover band plus title and byline
    expect(
      getCardFrame(tweet({ imageUrl: "https://pbs.twimg.com/c.jpg" }), CONTEXT),
    ).toEqual(
      getCardFrame(
        article({ kind: "webpage", coverFileKey: "u/cover.jpg" }),
        CONTEXT,
      ),
    );
    // No cover: title (inset for the badge), teaser and byline
    const coverless = article({
      kind: "article",
      description:
        "Twelve months ago I started a compost heap with no idea what I was doing.",
    });
    expect(getCardFrame(tweet({ imageUrl: null }), CONTEXT)).toEqual(
      getCardFrame(coverless, CONTEXT),
    );
    // A blank display name falls back to the handle in the byline
    expect(getCardFrame(tweet({ imageUrl: null }, " "), CONTEXT)).toEqual(
      getCardFrame(
        article(
          {
            kind: "article",
            description:
              "Twelve months ago I started a compost heap with no idea what I was doing.",
          },
          "@nadiabuilds",
        ),
        CONTEXT,
      ),
    );
  });

  it("sizes a note by its content", () => {
    const short = getCardFrame(
      item({ kind: "note", noteDetails: { content: "hi" } }),
      CONTEXT,
    );
    const long = getCardFrame(
      item({ kind: "note", noteDetails: { content: "word ".repeat(80) } }),
      CONTEXT,
    );
    expect(ratio(long)).toBeGreaterThan(ratio(short));
  });

  it("gives products and Instagram posts their cover's shape, or square", () => {
    expect(
      getCardFrame(
        item({
          kind: "product",
          productDetails: { images: [{ width: 2, height: 3 }] },
        }),
        CONTEXT,
      ),
    ).toEqual({ width: 2, height: 3 });
    expect(getCardFrame(item({ kind: "product" }), CONTEXT)).toEqual({
      width: 1,
      height: 1,
    });
    expect(getCardFrame(item({ kind: "instagram" }), CONTEXT)).toEqual({
      width: 1,
      height: 1,
    });
  });

  it("sizes an unresolved URL from its insert-time hint, or 4:3", () => {
    expect(
      getCardFrame(
        item({
          sourceType: "url",
          meta: { aspectHint: { width: 16, height: 9 } },
        }),
        CONTEXT,
      ),
    ).toMatchObject({ width: 16, height: 9 });
    expect(getCardFrame(item({ sourceType: "url" }), CONTEXT)).toEqual({
      width: 4,
      height: 3,
    });
  });

  it("gives books their padded cover tile", () => {
    const frame = getCardFrame(item({ kind: "book" }), CONTEXT);
    expect(frame.width).toBeGreaterThan(0);
    expect(frame.height).toBeGreaterThan(frame.width);
  });
});
