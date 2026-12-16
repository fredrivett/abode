"use client";

import posthog from "posthog-js";
import { toast } from "sonner";
import { api } from "@/lib/api-client";
import { useRefreshCachedItems } from "@/lib/api-hooks";
import type { ItemRoom } from "@/lib/types/item";

type RoomRef = { id: string; name: string };

/**
 * Adds an item to, or removes it from, a manual room. Shared by the detail
 * dialog's room picker and the grid card's menu. Each tracks and toasts, then
 * refetches the item so every cached copy shows its new room list.
 */
export function useRoomMembership(itemId: string) {
  const refreshCachedItems = useRefreshCachedItems();

  /** Resolves the room as the item now lists it, or null when it failed */
  const addToRoom = async (room: RoomRef): Promise<ItemRoom | null> => {
    try {
      const response = await api.post<{ room: ItemRoom }>(
        `/api/v1/rooms/${room.id}/items`,
        { itemId },
      );
      // Not the room name: rooms can be private and their names are content
      posthog.capture("item_added_to_room", {
        item_id: itemId,
        room_id: room.id,
      });
      toast.success(`Added to ${room.name}`);
      void refreshCachedItems([itemId]);
      return response.room;
    } catch (error) {
      posthog.captureException(error);
      toast.error("Failed to add to room");
      return null;
    }
  };

  const removeFromRoom = async (room: RoomRef): Promise<boolean> => {
    try {
      await api.delete(`/api/v1/rooms/${room.id}/items`, {
        body: JSON.stringify({ itemId }),
      });
      toast.success(`Removed from ${room.name}`);
      void refreshCachedItems([itemId]);
      return true;
    } catch (error) {
      posthog.captureException(error);
      toast.error("Failed to remove from room");
      return false;
    }
  };

  return { addToRoom, removeFromRoom };
}
