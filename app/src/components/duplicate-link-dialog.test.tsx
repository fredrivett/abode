import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DuplicateLinkDialog } from "./duplicate-link-dialog";

const item = {
  id: "item-1",
  title: null,
  sourceUrl: "https://example.com/some/post/",
  createdAt: new Date().toISOString(),
};

describe("DuplicateLinkDialog", () => {
  it.each([
    ["Save again", "add"],
    ["View saved item", "view"],
    ["Cancel", "cancel"],
  ])("reports %s once, as %s", (label, choice) => {
    const onChoice = vi.fn();
    render(<DuplicateLinkDialog item={item} onChoice={onChoice} />);

    fireEvent.click(screen.getByRole("button", { name: label }));

    expect(onChoice).toHaveBeenCalledOnce();
    expect(onChoice).toHaveBeenCalledWith(choice);
  });

  it("shows the link when the saved item has no title yet", () => {
    render(<DuplicateLinkDialog item={item} onChoice={vi.fn()} />);
    expect(screen.getByText("example.com/some/post")).toBeTruthy();
  });
});
