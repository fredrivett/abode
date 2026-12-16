import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api-client";
import type { Item } from "@/lib/types/item";
import { useUserStore } from "@/stores/user-store";
import { ItemCardContextMenu } from "./item-card-context-menu";

vi.mock("@/lib/supabase/client");
const { toast } = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/api-client", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  isDailyLimitError: () => false,
}));

const note = {
  id: "item-1",
  kind: "note",
  sourceUrl: null,
  fileKey: null,
  sourceFileKey: null,
  coverFileKey: null,
  sharedAt: null,
  excludeFromPublicRooms: false,
  rooms: [],
} as unknown as Item;

type Props = Parameters<typeof ItemCardContextMenu>[0];

function renderMenu(props: Partial<Props> = {}, children?: ReactNode) {
  const onOpen = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ItemCardContextMenu
        item={note}
        name="Weekly review"
        canEdit={false}
        onOpen={onOpen}
        onDelete={vi.fn()}
        {...props}
      >
        {children ?? <button type="button">Card</button>}
      </ItemCardContextMenu>
    </QueryClientProvider>,
  );
  return { onOpen };
}

function openMenu() {
  fireEvent.contextMenu(screen.getByText("Card"));
}

// Plain, checkbox and radio items alike, in menu order
const menuItemNames = () =>
  [...document.querySelectorAll('[role^="menuitem"]')].map(
    (el) => el.textContent?.trim() ?? "",
  );

afterEach(() => {
  useUserStore.setState({ isAdmin: undefined, username: undefined });
  vi.clearAllMocks();
});

describe("ItemCardContextMenu", () => {
  it("opens on right-click instead of the browser menu", () => {
    const { onOpen } = renderMenu();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(screen.getByText("Card"), event);

    expect(event.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("shows a visitor only the read-only entries", () => {
    renderMenu({ item: { ...note, sourceUrl: "https://example.com/post" } });
    openMenu();

    expect(menuItemNames()).toEqual(["Open", "Open original", "Copy link"]);
    expect(
      screen.getByRole("menuitem", { name: "Open original" }),
    ).toHaveAttribute("href", "https://example.com/post");
  });

  it("offers no link entries for a source URL that isn't http(s)", () => {
    renderMenu({ item: { ...note, sourceUrl: "javascript:alert(1)" } });
    openMenu();

    expect(menuItemNames()).toEqual(["Open"]);
  });

  it("gives the owner their actions, without the admin group", () => {
    renderMenu({ canEdit: true });
    openMenu();

    expect(menuItemNames()).toEqual([
      "Open",
      "Add to room",
      "Share via link",
      "Exclude from public rooms",
      "Delete",
    ]);
  });

  it("adds the admin group for admins, even on someone else's item", () => {
    useUserStore.setState({ isAdmin: true });
    renderMenu();
    openMenu();

    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(menuItemNames()).toEqual([
      "Open",
      "Inspect",
      "Copy item ID",
      "Reanalyse",
    ]);
    expect(screen.getByRole("menuitem", { name: "Inspect" })).toHaveAttribute(
      "href",
      "/admin/items/item-1",
    );
  });

  it("offers kind-specific actions only where they apply", () => {
    renderMenu({
      canEdit: true,
      item: {
        ...note,
        kind: "article",
        coverFileKey: "cover.webp",
        articleDetails: { readAt: null },
      } as unknown as Item,
    });
    openMenu();

    const names = menuItemNames();
    expect(names).toContain("Mark as read");
    expect(names).toContain("Show cover");
    expect(names).not.toContain("Download");
    expect(names).not.toContain("Reading status");
  });

  it("labels a PDF's download and books' reading status", () => {
    renderMenu({
      canEdit: true,
      item: {
        ...note,
        kind: "book",
        fileKey: "page-1.webp",
        sourceFileKey: "doc.pdf",
        bookDetails: { status: null },
      } as unknown as Item,
    });
    openMenu();

    const names = menuItemNames();
    expect(names).toContain("Download PDF");
    expect(names).toContain("Reading status");
    expect(names).not.toContain("Mark as read");
  });

  it("turns sharing on from the menu", async () => {
    vi.mocked(api.patch).mockResolvedValue({ ...note, sharedAt: "now" });
    renderMenu({ canEdit: true });
    openMenu();

    const share = screen.getByRole("menuitemcheckbox", {
      name: "Share via link",
    });
    expect(share).toHaveAttribute("aria-checked", "false");
    fireEvent.click(share);

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith("/api/v1/items/item-1", {
        shared: true,
      }),
    );
  });

  it("hides the item's type from home, with an undo that keeps later changes", async () => {
    vi.mocked(api.get).mockResolvedValue({
      hiddenKinds: ["image"],
      hiddenCount: 3,
    });
    vi.mocked(api.patch).mockResolvedValue({});
    renderMenu({ canEdit: true });
    openMenu();

    const show = await screen.findByRole("menuitemcheckbox", {
      name: "Show notes on home",
    });
    expect(show).toHaveAttribute("aria-checked", "true");
    // Videos get hidden elsewhere while the toast is up
    vi.mocked(api.get).mockResolvedValue({
      hiddenKinds: ["image", "note", "video"],
      hiddenCount: 5,
    });
    fireEvent.click(show);

    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(api.patch).toHaveBeenCalledWith("/api/v1/user/home-feed", {
      hiddenKinds: ["image", "note"],
    });
    const [title, { action }] = vi.mocked(toast).mock.calls[0];
    expect(title).toBe("Notes hidden from home");

    // Reopening the menu reloads the rules, picking up the videos
    openMenu();
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemcheckbox", { name: "Show notes on home" }),
      ).toHaveAttribute("aria-checked", "false"),
    );

    action.onClick();
    await waitFor(() =>
      expect(api.patch).toHaveBeenLastCalledWith("/api/v1/user/home-feed", {
        hiddenKinds: ["image", "video"],
      }),
    );
  });

  it("loads owner-only fields a room view's item lacks before showing them", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [{ ...note, sharedAt: "2026-12-01T00:00:00.000Z" }],
    });
    const { sharedAt: _, ...roomItem } = note;
    renderMenu({ canEdit: true, item: roomItem as Item });
    openMenu();

    expect(menuItemNames()).not.toContain("Share via link");
    expect(
      await screen.findByRole("menuitemcheckbox", { name: "Share via link" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(api.get).toHaveBeenCalledWith(
      "/api/v1/items?ids=item-1",
      expect.anything(),
    );
  });

  it("removes the item from the room the card is shown in", async () => {
    vi.mocked(api.delete).mockResolvedValue({});
    const onRemoved = vi.fn();
    renderMenu({
      canEdit: true,
      room: { id: "room-1", name: "Seahaven", onRemoved },
    });
    openMenu();

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from this room" }),
    );

    await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
    expect(api.delete).toHaveBeenCalledWith("/api/v1/rooms/room-1/items", {
      body: JSON.stringify({ itemId: "item-1" }),
    });
  });

  it("ignores right-clicks inside a portal, such as the detail dialog", () => {
    renderMenu({}, createPortal(<p>Dialog text</p>, document.body));

    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(screen.getByText("Dialog text"), event);

    expect(event.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
