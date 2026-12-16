"use client";

import type { BookReadingStatus, ProcessingStatus } from "@prisma/client";
import posthog from "posthog-js";
import { toast } from "sonner";
import { api, isDailyLimitError } from "@/lib/api-client";
import { useRefreshCachedItems, useReplaceCachedItem } from "@/lib/api-hooks";
import { downloadFileName } from "@/lib/items/download-file-name";
import { createLogger } from "@/lib/logger.client";
import { createClient } from "@/lib/supabase/client";
import type { Item } from "@/lib/types/item";
import { getAppBaseUrl } from "@/lib/url";
import { DAILY_LIMIT_REACHED_MESSAGE } from "@/lib/usage-limits.shared";
import { useUserStore } from "@/stores/user-store";

const log = createLogger("items/use-item-actions");

/**
 * One-step item actions shared by the detail dialog and the grid card's
 * right-click menu. Each saves, writes the updated item into the caches (so the
 * grid, room views and an open dialog all pick it up), tracks and toasts, and
 * resolves whether it worked so callers can revert optimistic UI.
 */
export function useItemActions(item: Item) {
  const replaceCachedItem = useReplaceCachedItem();
  const refreshCachedItems = useRefreshCachedItems();
  const username = useUserStore((state) => state.username);

  // The public link to the item, once the owner has a username
  const shareUrl = username
    ? `${getAppBaseUrl()}/@${username}/items/${item.id}`
    : null;

  const patch = async (body: Record<string, unknown>) =>
    replaceCachedItem(await api.patch<Item>(`/api/v1/items/${item.id}`, body));

  const setShared = async (shared: boolean) => {
    try {
      await patch({ shared });
      posthog.capture("item_share_toggled", { item_id: item.id, shared });
      toast.success(shared ? "Sharing enabled" : "Sharing stopped");
      return true;
    } catch (error) {
      log.error({ error }, "Share toggle error");
      toast.error("Failed to update sharing");
      return false;
    }
  };

  const setExcludeFromPublicRooms = async (exclude: boolean) => {
    try {
      await patch({ excludeFromPublicRooms: exclude });
      posthog.capture("item_privacy_updated", {
        item_id: item.id,
        exclude_from_public: exclude,
      });
      toast.success(
        exclude ? "Excluded from public rooms" : "Included in public rooms",
      );
      return true;
    } catch (error) {
      log.error({ error }, "Exclude toggle error");
      toast.error("Failed to update setting");
      return false;
    }
  };

  const setCoverHidden = async (hidden: boolean) => {
    try {
      await patch({ coverHidden: hidden });
      posthog.capture("item_cover_visibility_updated", {
        item_id: item.id,
        cover_hidden: hidden,
      });
      toast.success(hidden ? "Cover hidden" : "Cover shown");
      return true;
    } catch (error) {
      log.error({ error }, "Cover toggle error");
      toast.error("Failed to update setting");
      return false;
    }
  };

  const setBookStatus = async (status: BookReadingStatus | null) => {
    try {
      await patch({ bookReading: { status } });
      if (status) {
        posthog.capture("item_reading_status_updated", {
          item_id: item.id,
          status,
        });
      }
      return true;
    } catch (error) {
      log.error({ error }, "Reading status error");
      toast.error("Failed to update reading status");
      return false;
    }
  };

  /** Downloads the item's file under `name`; a PDF document gets its original PDF */
  const download = async (name: string) => {
    const downloadKey = item.sourceFileKey ?? item.fileKey;
    if (!downloadKey) {
      toast.error("No file available to download");
      return false;
    }
    try {
      // Created on use, so the sidebar renders without Supabase configured
      // (Storybook); the browser client is a singleton anyway
      const { data, error: downloadError } = await createClient()
        .storage.from("items")
        .download(downloadKey);
      if (downloadError || !data) {
        toast.error(downloadError?.message || "Failed to download file");
        return false;
      }

      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = downloadFileName({
        name,
        originalName: item.meta?.originalName,
        isPdf: !!item.sourceFileKey,
      });
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      posthog.capture("item_downloaded", {
        item_id: item.id,
        item_kind: item.kind,
        is_pdf: !!item.sourceFileKey,
      });
      toast.success("Download started");
      return true;
    } catch (error) {
      log.error({ error }, "Download error");
      posthog.captureException(error);
      toast.error("Failed to download file");
      return false;
    }
  };

  /** Reruns analysis; resolves the new processing status, or null when it failed */
  const reanalyse = async (): Promise<ProcessingStatus | null> => {
    try {
      const response = await api.post<{ processingStatus: ProcessingStatus }>(
        `/api/v1/items/${item.id}/retry`,
      );
      void refreshCachedItems([item.id]);
      posthog.capture("item_retry", {
        item_id: item.id,
        item_kind: item.kind,
        source_type: item.sourceType,
      });
      // Completed means nothing will rerun (e.g. no background processing)
      toast.success(
        response.processingStatus === "completed"
          ? "Item ready"
          : "Retrying analysis...",
      );
      return response.processingStatus;
    } catch (error) {
      log.error({ error }, "Retry error");
      posthog.captureException(error);
      toast.error(
        isDailyLimitError(error)
          ? DAILY_LIMIT_REACHED_MESSAGE
          : "Failed to retry analysis",
      );
      return null;
    }
  };

  return {
    shareUrl,
    setShared,
    setExcludeFromPublicRooms,
    setCoverHidden,
    setBookStatus,
    download,
    reanalyse,
  };
}
