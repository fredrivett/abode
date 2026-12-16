"use client";

import type { ProcessingStatus } from "@prisma/client";
import { usePathname, useRouter } from "next/navigation";
import posthog from "posthog-js";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import type {
  DuplicateLinkChoice,
  DuplicateLinkItem,
} from "@/components/duplicate-link-dialog";
import { api, isDailyLimitError } from "@/lib/api-client";
import { useNoteIfHiddenFromHome, useRevealCreatedItem } from "@/lib/api-hooks";
import { getImagePreview } from "@/lib/image-preview";
import {
  openSavedItem,
  savedItemToastId,
  viewSavedItemAction,
} from "@/lib/items/view-saved-item";
import { createLogger } from "@/lib/logger.client";
import { createClient } from "@/lib/supabase/client";
import { PDF_MIME_TYPE, validateUploadFile } from "@/lib/uploads";
import { isValidUrl } from "@/lib/url-utils";
import { DAILY_LIMIT_REACHED_MESSAGE } from "@/lib/usage-limits.shared";
import { useMilestoneStore } from "@/stores/milestone-store";

const log = createLogger("hooks/use-upload");

/** What the create routes return that the toasts need */
type CreatedItem = { id: string; processingStatus: ProcessingStatus };

/** A link save returns the already-saved item instead when there is one */
type SavedUrlItem = CreatedItem & DuplicateLinkItem & { duplicate: boolean };

interface UseUploadOptions {
  onSuccess?: () => void;
  onError?: (error: string) => void;
}

/** Where a file upload started, for analytics */
export type FileUploadSource =
  | "dialog_picker"
  | "dialog_drop"
  | "dashboard_drop"
  | "dashboard_paste"
  | "empty_state_picker";

interface UseUploadReturn {
  handleUrlSubmit: (url: string) => Promise<boolean>;
  handleFileUpload: (
    file: File,
    options?: { source?: FileUploadSource },
  ) => Promise<boolean>;
  isUrlLoading: boolean;
  isFileLoading: boolean;
  isLoading: boolean;
  /** Props for the `DuplicateLinkDialog` the caller renders */
  duplicateLink: {
    item: DuplicateLinkItem | null;
    onChoice: (choice: DuplicateLinkChoice) => void;
  };
}

/**
 * Manages URL submission and file uploads (images and PDFs).
 *
 * URL submissions are sent to the API for background processing.
 * File uploads go to Supabase Storage first, then create an item record via the API —
 * if the item creation fails the uploaded file is cleaned up automatically. An
 * image becomes an `image` item; a PDF becomes a `document` whose pages are
 * rendered and read in the background.
 *
 * Both paths show toast notifications, track milestones, invalidate the items cache,
 * and redirect to the dashboard when the user isn't already there.
 *
 * A link the user already saved isn't saved again until they say so: the
 * caller renders `DuplicateLinkDialog` with `duplicateLink`, which offers the
 * saved item or a second save.
 */
export function useUpload(options: UseUploadOptions = {}): UseUploadReturn {
  const { onSuccess, onError } = options;
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const pathname = usePathname();
  const revealCreatedItem = useRevealCreatedItem();
  const noteIfHiddenFromHome = useNoteIfHiddenFromHome();
  const [isUrlLoading, setIsUrlLoading] = useState(false);
  const [isFileLoading, setIsFileLoading] = useState(false);
  const [duplicate, setDuplicate] = useState<{
    item: DuplicateLinkItem;
    resolve: (choice: DuplicateLinkChoice) => void;
  } | null>(null);

  const askAboutDuplicate = useCallback(
    (item: DuplicateLinkItem) =>
      new Promise<DuplicateLinkChoice>((resolve) =>
        setDuplicate({ item, resolve }),
      ),
    [],
  );

  const isOnDashboard = pathname === "/" || pathname.startsWith("/dashboard");

  const handleUrlSubmit = useCallback(
    async (url: string): Promise<boolean> => {
      if (!url.trim()) {
        return false;
      }

      if (!isValidUrl(url)) {
        const errorMsg = "Please enter a valid URL";
        toast.error(errorMsg);
        onError?.(errorMsg);
        return false;
      }

      setIsUrlLoading(true);
      try {
        let created = await api.post<SavedUrlItem>("/api/v1/items/from-url", {
          url,
        });
        if (created.duplicate) {
          setIsUrlLoading(false);
          const choice = await askAboutDuplicate(created);
          posthog.capture("duplicate_url_choice", { choice });
          if (choice === "cancel") return false;
          if (choice === "view") {
            openSavedItem(created.id);
            // Done with the link, so close whatever asked for it
            onSuccess?.();
            return false;
          }
          setIsUrlLoading(true);
          created = await api.post<SavedUrlItem>("/api/v1/items/from-url", {
            url,
            allowDuplicate: true,
          });
        }
        // A completed save means the instance has no background processing
        toast.success(
          created.processingStatus === "completed"
            ? "URL saved"
            : "URL added — processing in background",
          {
            id: savedItemToastId(created.id),
            action: viewSavedItemAction(created.id),
          },
        );
        useMilestoneStore.getState().markComplete("save_first_url");
        if (isOnDashboard) {
          void revealCreatedItem(created.id);
        } else {
          router.push("/dashboard");
          void noteIfHiddenFromHome(created.id);
        }
        onSuccess?.();
        return true;
      } catch (error) {
        log.error({ error }, "URL submission error");
        const errorMsg = isDailyLimitError(error)
          ? DAILY_LIMIT_REACHED_MESSAGE
          : "Failed to add URL. Please try again.";
        toast.error(errorMsg);
        onError?.(errorMsg);
        return false;
      } finally {
        setIsUrlLoading(false);
      }
    },
    [
      router,
      revealCreatedItem,
      noteIfHiddenFromHome,
      onSuccess,
      onError,
      isOnDashboard,
      askAboutDuplicate,
    ],
  );

  const handleFileUpload = useCallback(
    async (
      file: File,
      { source }: { source?: FileUploadSource } = {},
    ): Promise<boolean> => {
      const validation = validateUploadFile(file);
      if (!validation.ok) {
        if (validation.kind === "pdf") {
          posthog.capture("pdf_upload_rejected", {
            reason: "too_large",
            file_size: file.size,
            source,
          });
        }
        toast.error(validation.error);
        onError?.(validation.error);
        return false;
      }
      const isPdf = validation.kind === "pdf";

      setIsFileLoading(true);
      try {
        const {
          data: { user },
          error: authError,
        } = await supabase.auth.getUser();

        if (authError || !user) {
          const errorMsg = "You must be signed in to upload.";
          toast.error(errorMsg);
          onError?.(errorMsg);
          return false;
        }

        let dimensions: { width: number; height: number } | undefined;
        let blurDataUrl: string | null = null;
        if (!isPdf) {
          try {
            const preview = await getImagePreview(file);
            dimensions = { width: preview.width, height: preview.height };
            blurDataUrl = preview.blurDataUrl;
          } catch (error) {
            log.warn({ error }, "Failed to read image preview");
          }
        }

        const ext = isPdf
          ? "pdf"
          : file.name.includes(".")
            ? file.name.split(".").pop()?.toLowerCase()
            : undefined;
        const objectPath = `${user.id}/${crypto.randomUUID()}${ext ? `.${ext}` : ""}`;

        const { error: uploadError } = await supabase.storage
          .from("items")
          .upload(objectPath, file, {
            contentType: isPdf
              ? PDF_MIME_TYPE
              : file.type || "application/octet-stream",
            upsert: false,
          });

        if (uploadError) {
          toast.error(uploadError.message);
          onError?.(uploadError.message);
          return false;
        }

        let created: CreatedItem;
        try {
          if (isPdf) {
            created = await api.post<CreatedItem>(
              "/api/v1/items/documents/pdf",
              { fileKey: objectPath, originalName: file.name, size: file.size },
            );
            posthog.capture("pdf_uploaded", {
              item_id: created.id,
              file_size: file.size,
              source,
            });
          } else {
            created = await api.post<CreatedItem>("/api/v1/items", {
              kind: "image",
              fileKey: objectPath,
              meta: {
                originalName: file.name,
                size: file.size,
                type: file.type,
                width: dimensions?.width,
                height: dimensions?.height,
                ...(blurDataUrl ? { blurDataUrl } : {}),
              },
              sourceType: "upload",
            });
          }
        } catch (itemError) {
          await supabase.storage.from("items").remove([objectPath]);
          throw itemError;
        }

        if (isPdf) {
          toast.success(
            created.processingStatus === "completed"
              ? "PDF added"
              : "PDF added — reading its pages",
            {
              id: savedItemToastId(created.id),
              action: viewSavedItemAction(created.id),
            },
          );
        } else {
          toast.success("Upload complete", {
            id: savedItemToastId(created.id),
            action: viewSavedItemAction(created.id),
          });
          useMilestoneStore.getState().markComplete("upload_first_image");
        }
        if (isOnDashboard) {
          void revealCreatedItem(created.id);
        } else {
          router.push("/dashboard");
          void noteIfHiddenFromHome(created.id);
        }
        onSuccess?.();
        return true;
      } catch (error) {
        log.error({ error }, "File upload error");
        const errorMsg = isDailyLimitError(error)
          ? DAILY_LIMIT_REACHED_MESSAGE
          : "Upload failed. Please try again.";
        toast.error(errorMsg);
        onError?.(errorMsg);
        return false;
      } finally {
        setIsFileLoading(false);
      }
    },
    [
      router,
      supabase,
      revealCreatedItem,
      noteIfHiddenFromHome,
      onSuccess,
      onError,
      isOnDashboard,
    ],
  );

  return {
    handleUrlSubmit,
    handleFileUpload,
    isUrlLoading,
    isFileLoading,
    isLoading: isUrlLoading || isFileLoading,
    duplicateLink: {
      item: duplicate?.item ?? null,
      onChoice: (choice) => {
        duplicate?.resolve(choice);
        setDuplicate(null);
      },
    },
  };
}
