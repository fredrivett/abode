"use client";

import type { ItemKind } from "@prisma/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import posthog from "posthog-js";
import { toast } from "sonner";
import { api } from "@/lib/api-client";
import { HOME_FEED_QUERY_KEY, ITEMS_QUERY_KEY } from "@/lib/api-hooks";

export type HomeFeedSettings = {
  hiddenKinds: ItemKind[];
  hiddenCount: number;
};

/**
 * The item kinds hidden from the home grid, and how many items they hide.
 * Shared by the search bar's hidden-items control, the item cards and
 * Settings → Home feed so all three stay in sync.
 */
export function useHomeFeed({ enabled = true } = {}) {
  const queryClient = useQueryClient();
  const query = useQuery<HomeFeedSettings>({
    queryKey: HOME_FEED_QUERY_KEY,
    queryFn: () => api.get("/api/v1/user/home-feed"),
    enabled,
  });

  const mutation = useMutation<
    unknown,
    Error,
    { hiddenKinds: ItemKind[]; source: "settings" | "item_menu" },
    { previous?: HomeFeedSettings }
  >({
    mutationFn: ({ hiddenKinds }) =>
      api.patch("/api/v1/user/home-feed", { hiddenKinds }),
    onMutate: async ({ hiddenKinds }) => {
      await queryClient.cancelQueries({ queryKey: HOME_FEED_QUERY_KEY });
      const previous =
        queryClient.getQueryData<HomeFeedSettings>(HOME_FEED_QUERY_KEY);
      if (previous) {
        queryClient.setQueryData(HOME_FEED_QUERY_KEY, {
          ...previous,
          hiddenKinds,
          // Only the server can count a new set; an empty one hides nothing
          ...(hiddenKinds.length === 0 && { hiddenCount: 0 }),
        });
      }
      return { previous };
    },
    onSuccess: (_data, { hiddenKinds, source }) => {
      posthog.capture("home_feed_hidden_kinds_changed", {
        hidden_kinds: hiddenKinds,
        source,
      });
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(HOME_FEED_QUERY_KEY, context.previous);
      }
      toast.error("Failed to update home feed");
    },
    onSettled: () => {
      // The count and the grid both depend on the rules
      void queryClient.invalidateQueries({ queryKey: HOME_FEED_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ITEMS_QUERY_KEY });
    },
  });

  return {
    settings: query.data,
    loadFailed: query.isError,
    retry: query.refetch,
    setHiddenKinds: mutation.mutate,
    isSaving: mutation.isPending,
  };
}
