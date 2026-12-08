"use client";

import { useRef } from "react";
import { ArticleCard } from "@/components/article/article-card";
import { TwitterIcon } from "@/components/icons/platform-icons";
import { AutoplayVideo } from "@/components/media/autoplay-video";
import { BlurPlaceholder } from "@/components/ui/blur-placeholder";
import {
  CardCornerBadge,
  CardPlayIndicator,
  CardTag,
} from "@/components/ui/card-overlay";
import { Img } from "@/components/ui/img";
import { useAutoplayAllowed } from "@/hooks/use-autoplay-allowed";
import { useImageLoaded } from "@/hooks/use-image-loaded";
import { useIsOverflowing } from "@/hooks/use-is-overflowing";
import { CARD_BADGE_EXTENT_EM, textCardStyle } from "@/lib/grid-styles";
import { tweetImageAlt } from "@/lib/twitter/image-alt";
import { twitterImageSrc } from "@/lib/twitter/image-src";
import { parseTweetText } from "@/lib/twitter/parse-tweet-text";
import {
  tweetArticleCard,
  tweetAuthorLabel,
  tweetPreviewText,
} from "@/lib/twitter/preview-text";
import { getTwitterVideoSrc } from "@/lib/twitter/video-src";
import { cn } from "@/lib/utils";
import type { TwitterDetails } from "./types";

type TwitterCardProps = {
  twitterDetails: TwitterDetails;
  itemId: string;
  /** LQIP placeholder for the cover media, shown blurred while it loads. */
  blurDataUrl?: string | null;
  onClick: () => void;
  className?: string;
};

/**
 * Grid card for displaying a tweet preview.
 * Shows the tweet's media (or an X branding placeholder when there is none).
 * Videos and GIFs autoplay muted while in the viewport, unless the user
 * prefers reduced motion or has data saver enabled.
 */
export function TwitterCard({
  twitterDetails,
  itemId,
  blurDataUrl,
  onClick,
  className,
}: TwitterCardProps) {
  const { media, card } = twitterDetails;
  // Prefer our re-hosted avatar copy, falling back to the original twimg URL
  const authorAvatarSrc = twitterImageSrc(
    twitterDetails.authorAvatarFileKey,
    twitterDetails.authorAvatarUrl,
    "thumb",
  );
  const autoplayAllowed = useAutoplayAllowed();
  const textRef = useRef<HTMLDivElement>(null);
  const isTextOverflowing = useIsOverflowing(textRef);
  const previewText = tweetPreviewText(twitterDetails);

  // Get preview image: use cover media index, falling back to first item or
  // link card. Prefer our re-hosted copy, falling back to the original twimg URL.
  const coverIndex = twitterDetails.coverMediaIndex ?? 0;
  const coverMedia = media?.[coverIndex] ?? media?.[0];
  const previewImage =
    coverMedia?.type === "photo"
      ? twitterImageSrc(coverMedia.fileKey, coverMedia.url, "grid")
      : (twitterImageSrc(coverMedia?.fileKey, coverMedia?.posterUrl, "grid") ??
        twitterImageSrc(card?.imageFileKey, card?.imageUrl, "grid"));

  const { loaded: previewLoaded, imgProps } = useImageLoaded(previewImage);

  const isPlayable =
    coverMedia?.type === "video" || coverMedia?.type === "animated_gif";
  // Lowest bitrate for in-feed autoplay — bandwidth over fidelity
  const videoSrc =
    isPlayable && coverMedia
      ? getTwitterVideoSrc({ media: coverMedia, quality: "lowest", itemId })
      : null;
  const shouldAutoplay = autoplayAllowed && !!videoSrc;

  const article = tweetArticleCard(twitterDetails);
  if (article) {
    return (
      <ArticleCard
        title={article.title}
        description={article.description}
        content={null}
        domain={null}
        readingTime={null}
        author={tweetAuthorLabel(twitterDetails)}
        faviconUrl={authorAvatarSrc}
        coverUrl={previewImage}
        coverBlurDataUrl={blurDataUrl}
        statusBadge={<CardCornerBadge icon={<TwitterIcon />} />}
        reserveBadgeSpace
        onClick={onClick}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group relative flex h-full w-full cursor-pointer flex-col overflow-hidden rounded-lg border border-gray-200 bg-white transition-colors hover:border-gray-300 dark:border-gray-800 dark:bg-gray-900 dark:hover:border-gray-700",
        className,
      )}
      style={textCardStyle}
      // Text-only tweets are sized to their text (an empty one shows the X placeholder)
      data-card-fit={
        previewText && !videoSrc && !previewImage ? "tweet" : undefined
      }
    >
      {/* Media preview area - grows to fill available space */}
      {shouldAutoplay && videoSrc ? (
        <div className="relative min-h-0 w-full flex-1 overflow-hidden bg-gray-100 dark:bg-gray-800">
          <AutoplayVideo
            src={videoSrc}
            posterUrl={twitterImageSrc(
              coverMedia?.fileKey,
              coverMedia?.posterUrl,
              "grid",
            )}
          />
          {/* GIF badge */}
          {coverMedia?.type === "animated_gif" && (
            <CardTag corner="bottom-left">GIF</CardTag>
          )}
        </div>
      ) : previewImage ? (
        <div className="relative min-h-0 w-full flex-1 overflow-hidden bg-gray-100 dark:bg-gray-800">
          {/* biome-ignore lint/performance/noImgElement: external Twitter image URL */}
          <img
            {...imgProps}
            alt={tweetImageAlt({
              name: twitterDetails.authorName,
              username: twitterDetails.authorUsername,
            })}
            className="h-full w-full object-cover"
            loading="lazy"
          />
          {blurDataUrl && (
            <BlurPlaceholder
              blurDataUrl={blurDataUrl}
              visible={!previewLoaded}
            />
          )}
          {/* Play indicator for videos/GIFs that aren't autoplaying */}
          {isPlayable && <CardPlayIndicator />}
        </div>
      ) : previewText ? (
        // No media - show the tweet text (with author), clipped with a fade
        <div className="flex min-h-0 w-full flex-1 flex-col gap-2 overflow-hidden p-4 text-left">
          {/* Right padding keeps a long name from running under the X badge */}
          <div
            className="flex shrink-0 items-center gap-2"
            style={{ paddingRight: `calc(${CARD_BADGE_EXTENT_EM}em - 1rem)` }}
          >
            {authorAvatarSrc ? (
              // Decorative: the author name renders as visible text alongside
              <Img
                src={authorAvatarSrc}
                alt=""
                className="size-6 shrink-0 rounded-full"
                loading="lazy"
              />
            ) : null}
            <span className="truncate font-semibold text-gray-800 text-sm dark:text-gray-200">
              {twitterDetails.authorName ?? `@${twitterDetails.authorUsername}`}
            </span>
          </div>
          <div
            ref={textRef}
            className="relative min-h-0 flex-1 overflow-hidden"
          >
            <p className="whitespace-pre-wrap text-gray-900 text-sm leading-snug dark:text-gray-100">
              {parseTweetText(previewText)}
              {/* Long-form post: the saved text stops mid-thought */}
              {twitterDetails.isTruncated && "…"}
            </p>
            {/* Fade out clipped text — only when there's more below the fold */}
            {isTextOverflowing && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5em] bg-gradient-to-t from-white dark:from-gray-900" />
            )}
          </div>
        </div>
      ) : (
        // No media and no text - centered X branding, grows to fill available space
        <div className="flex min-h-0 w-full flex-1 items-center justify-center bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-800 dark:to-gray-900">
          <TwitterIcon className="size-12 text-gray-300 dark:text-gray-600" />
        </div>
      )}

      <CardCornerBadge icon={<TwitterIcon />} />
    </button>
  );
}
