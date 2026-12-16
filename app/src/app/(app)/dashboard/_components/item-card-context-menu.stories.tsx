import type { Meta, StoryObj } from "@storybook/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, fireEvent, screen, waitFor, within } from "storybook/test";
import { NoteCard } from "@/components/note/note-card";
import { HOME_FEED_QUERY_KEY } from "@/lib/api-hooks";
import type { Item } from "@/lib/types/item";
import { useUserStore } from "@/stores/user-store";
import { ItemCardContextMenu } from "./item-card-context-menu";

const noop = () => {};
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
});
// Home hides documents, so articles show ticked under "Show articles on home"
queryClient.setQueryData(HOME_FEED_QUERY_KEY, {
  hiddenKinds: ["document"],
  hiddenCount: 4,
});

// A saved article: link entries, read toggle and cover toggle all apply
const article = {
  id: "item-1",
  kind: "article",
  sourceUrl: "https://example.com/post",
  fileKey: null,
  sourceFileKey: null,
  coverFileKey: "cover.webp",
  coverHidden: false,
  sharedAt: "2026-12-01T00:00:00.000Z",
  excludeFromPublicRooms: false,
  articleDetails: { readAt: null },
  rooms: [],
} as unknown as Item;

const meta = {
  title: "Grid/ItemCardContextMenu",
  component: ItemCardContextMenu,
  tags: ["autodocs"],
  parameters: { layout: "centered" },
  args: {
    item: article,
    name: "Weekly review",
    canEdit: true,
    onOpen: noop,
    onDelete: noop,
    children: (
      <NoteCard
        title="Weekly review"
        content="Shipped the note item type and cleared the review backlog."
        onClick={noop}
      />
    ),
  },
  decorators: [
    (Story) => (
      <QueryClientProvider client={queryClient}>
        {/* Room below the card for the menu to open into */}
        <div style={{ width: 260, height: 325, marginBottom: 360 }}>
          <Story />
        </div>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof ItemCardContextMenu>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Right-click opens the menu at the pointer */
const rightClickCard: Story["play"] = async ({ canvasElement }) => {
  const card = within(canvasElement).getByText("Weekly review");
  const rect = card.getBoundingClientRect();
  fireEvent.contextMenu(card, {
    clientX: rect.left + 60,
    clientY: rect.top + 40,
  });
  await waitFor(() => expect(screen.getByRole("menu")).toBeVisible());
};

/** The owner's own article, shown in one of their rooms */
export const Owner: Story = {
  args: { room: { id: "room-1", name: "Seahaven", onRemoved: noop } },
  play: rightClickCard,
};

/** A visitor viewing the article in someone's public room */
export const Visitor: Story = {
  args: { canEdit: false },
  play: rightClickCard,
};

/** An admin viewing someone else's item gets only the Admin group extra */
export const Admin: Story = {
  args: { canEdit: false },
  beforeEach: () => {
    useUserStore.setState({ isAdmin: true });
    return () => useUserStore.setState({ isAdmin: undefined });
  },
  play: rightClickCard,
};
