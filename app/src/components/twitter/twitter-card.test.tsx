import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TwitterCard } from "./twitter-card";
import type { TwitterDetails } from "./types";

// useAutoplayAllowed reads window.matchMedia on mount (absent in jsdom)
beforeAll(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

const baseTweet: TwitterDetails = {
  tweetId: "1",
  authorName: "Cora Meridian",
  authorUsername: "corameridian",
  authorAvatarUrl: null,
  text: "Every map is out of date the second it's printed.",
  postedAt: null,
  media: null,
  quotedTweetId: null,
  isTruncated: false,
  quotedTweet: null,
  poll: null,
  inReplyTo: null,
  card: null,
  coverMediaIndex: null,
};

describe("TwitterCard", () => {
  it("shows the tweet text and author when there is no media", () => {
    render(
      <TwitterCard
        twitterDetails={baseTweet}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(screen.getByText(/Every map is out of date/)).toBeInTheDocument();
    expect(screen.getByText("Cora Meridian")).toBeInTheDocument();
  });

  it("shows media instead of text when the tweet has a photo", () => {
    render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          media: [{ type: "photo", url: "https://example.com/p.jpg" }],
        }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(
      screen.queryByText(/Every map is out of date/),
    ).not.toBeInTheDocument();
    // The content image gets a concise, author-based alt (not the full tweet body)
    expect(
      screen.getByRole("img", {
        name: "Image from tweet by Cora Meridian",
      }),
    ).toBeInTheDocument();
  });

  it("marks the author avatar as decorative (name renders as text)", () => {
    const { container } = render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          authorAvatarUrl: "https://example.com/avatar.jpg",
        }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    const avatar = container.querySelector('img[src*="avatar.jpg"]');
    expect(avatar).not.toBeNull();
    expect(avatar).toHaveAttribute("alt", "");
  });

  it("serves the re-hosted avatar via the proxy when a fileKey exists", () => {
    const { container } = render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          authorAvatarUrl: "https://pbs.twimg.com/avatar.jpg",
          authorAvatarFileKey: "user/avatar.jpg",
        }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    const avatar = container.querySelector("img");
    expect(avatar?.getAttribute("src")).toContain("/api/v1/images/");
    expect(avatar?.getAttribute("src")).not.toContain("twimg");
  });

  it("falls back to the placeholder when there is neither media nor text", () => {
    render(
      <TwitterCard
        twitterDetails={{ ...baseTweet, text: null }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(screen.queryByText("Cora Meridian")).not.toBeInTheDocument();
  });

  it("renders the blur placeholder over the cover when provided", () => {
    const { container } = render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          media: [{ type: "photo", url: "https://example.com/p.jpg" }],
        }}
        blurDataUrl="data:image/webp;base64,BLUR"
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(
      container.querySelector(
        '[aria-hidden="true"][style*="background-image"]',
      ),
    ).not.toBeNull();
  });

  it("has no blur placeholder when blurDataUrl is absent", () => {
    const { container } = render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          media: [{ type: "photo", url: "https://example.com/p.jpg" }],
        }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(
      container.querySelector(
        '[aria-hidden="true"][style*="background-image"]',
      ),
    ).toBeNull();
  });

  it("ends a long-form post's cut-off text with an ellipsis", () => {
    render(
      <TwitterCard
        twitterDetails={{ ...baseTweet, isTruncated: true }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(screen.getByText(/the second it's printed\.…$/)).toBeInTheDocument();
  });

  it("shows an Article's title when the post has no text or cover", () => {
    render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          text: null,
          card: {
            type: "article",
            title: "Notes on mapmaking",
            description: "",
            url: "https://x.com/i/article/1",
            imageUrl: null,
          },
        }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(screen.getByText("Notes on mapmaking")).toBeInTheDocument();
  });

  it("captions an Article's cover with its title and author", () => {
    render(
      <TwitterCard
        twitterDetails={{
          ...baseTweet,
          text: "Do the maths.",
          card: {
            type: "article",
            title: "Notes on mapmaking",
            description: "Every map is a compromise.",
            url: "https://x.com/i/article/1",
            imageUrl: "https://pbs.twimg.com/media/cover.jpg",
          },
        }}
        itemId="item-1"
        onClick={() => {}}
      />,
    );
    expect(
      screen.getByRole("img", { name: "Notes on mapmaking" }),
    ).toHaveAttribute("src", "https://pbs.twimg.com/media/cover.jpg");
    expect(screen.getByText("Notes on mapmaking")).toBeInTheDocument();
    expect(screen.getByText("Cora Meridian")).toBeInTheDocument();
    // The post's own text gives way to the Article
    expect(screen.queryByText("Do the maths.")).not.toBeInTheDocument();
  });
});
