import type { TwitterDetails } from "@/components/twitter/types";

/**
 * The text a media-less tweet card shows: the tweet's text, else an X Article's
 * title (an Article post's own text is just its link). Shared by the card and
 * its height estimate so the two agree.
 */
export function tweetPreviewText(
  details: Pick<TwitterDetails, "text" | "card">,
): string | null {
  if (details.text) return details.text;
  return details.card?.type === "article" ? details.card.title || null : null;
}

/**
 * The X Article a media-less tweet links to: its card renders like a saved
 * article (cover, title, author byline). Shared by the card and its frame.
 */
export function tweetArticleCard(
  details: Pick<TwitterDetails, "card" | "media">,
) {
  return details.card?.type === "article" && !details.media?.length
    ? details.card
    : null;
}

/** The author as the Article card's byline shows them */
export function tweetAuthorLabel(
  details: Pick<TwitterDetails, "authorName" | "authorUsername">,
): string {
  return details.authorName?.trim() || `@${details.authorUsername}`;
}
