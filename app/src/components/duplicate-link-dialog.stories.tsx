import type { Meta, StoryObj } from "@storybook/nextjs";
import { fn } from "storybook/test";
import { DuplicateLinkDialog } from "./duplicate-link-dialog";

const threeDaysAgo = new Date(
  Date.now() - 3 * 24 * 60 * 60 * 1000,
).toISOString();

const meta = {
  title: "Upload/DuplicateLinkDialog",
  component: DuplicateLinkDialog,
  tags: ["autodocs"],
  args: { onChoice: fn() },
} satisfies Meta<typeof DuplicateLinkDialog>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    item: {
      id: "item-1",
      title: "The Bauhaus and the birth of modern design",
      sourceUrl: "https://en.wikipedia.org/wiki/Bauhaus",
      createdAt: threeDaysAgo,
    },
  },
};

/** Still being processed, so it has no title yet: the link stands in */
export const Untitled: Story = {
  args: {
    item: {
      id: "item-2",
      title: null,
      sourceUrl: "https://example.com/some/long/article-path",
      createdAt: threeDaysAgo,
    },
  },
};
