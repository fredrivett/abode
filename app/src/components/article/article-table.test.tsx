import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ReadOnlyArticle } from "@/app/(public)/[username]/items/[id]/_components/read-only-article";
import { HighlightableArticle } from "./highlightable-article";

vi.mock("@/lib/highlights/use-highlights", () => ({
  useItemHighlights: () => ({ data: [] }),
  useCreateHighlight: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteHighlight: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("./tweet-embed", () => ({ TweetEmbed: () => null }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const CONTENT =
  "Before\n\n<table><tbody><tr><td>Cell</td></tr></tbody></table>\n\nAfter";

it.each([
  [
    "owner's reader",
    <HighlightableArticle key="o" itemId="i" content={CONTENT} />,
  ],
  [
    "public reader",
    <ReadOnlyArticle key="p" content={CONTENT} highlights={[]} />,
  ],
])("puts tables in a keyboard-scrollable area in the %s", (_name, reader) => {
  render(reader);
  const area = screen.getByRole("region", { name: "Table" });
  expect(area).toContainElement(screen.getByRole("table"));
  expect(area).toHaveAttribute("tabindex", "0");
});
