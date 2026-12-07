"use client";

import type { ProcessingStatus } from "@prisma/client";
import { useRouter } from "next/navigation";
import posthog from "posthog-js";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api-client";
import { useInvalidateItems } from "@/lib/api-hooks";
import { viewSavedItemAction } from "@/lib/items/view-saved-item";
import { createLogger } from "@/lib/logger.client";
import { ROUTES } from "@/lib/routes";
import { useMilestoneStore } from "@/stores/milestone-store";

const log = createLogger("save/save-redirect");

/**
 * Saves the shared URL exactly once, then redirects to the dashboard with a
 * toast (`?share=`). Renders nothing — the feedback is the toast, not a screen.
 *
 * The POST (rather than a GET-time server save) plus the ref guard keep a
 * prefetch/refresh of `/save` from creating duplicate items. A link the user
 * already saved isn't saved again: the toast offers the saved item instead.
 */
export function SaveRedirect({ url }: { url: string }) {
  const router = useRouter();
  const invalidateItems = useInvalidateItems();
  const submitted = useRef(false);

  useEffect(() => {
    if (submitted.current) return;
    submitted.current = true;

    void (async () => {
      try {
        const created = await api.post<{
          id: string;
          processingStatus: ProcessingStatus;
          duplicate: boolean;
        }>("/api/v1/items/from-url", { url, source: "share_target" });
        if (created.duplicate) {
          // They still saved from their phone; the link was just already there
          useMilestoneStore.getState().markComplete("save_from_phone");
          // No screen to ask on, so say so instead of saving it twice
          toast.info("Already in your abode", {
            action: viewSavedItemAction(created.id),
          });
          router.replace(ROUTES.DASHBOARD);
          return;
        }
        const { markComplete } = useMilestoneStore.getState();
        markComplete("save_first_url");
        markComplete("save_from_phone");
        invalidateItems();
        // A completed save means the instance has no background processing
        const share =
          created.processingStatus === "completed" ? "saved_link" : "saved";
        router.replace(`${ROUTES.DASHBOARD}?share=${share}`);
      } catch (error) {
        log.error({ error }, "Share target save failed");
        posthog.captureException(error);
        posthog.capture("share_target_failed", { reason: "save_error" });
        router.replace(`${ROUTES.DASHBOARD}?share=error`);
      }
    })();
  }, [url, router, invalidateItems]);

  return null;
}
