import type { Meta, StoryObj } from "@storybook/nextjs";
import { fn } from "storybook/test";
import { HomeHiddenControl } from "./home-hidden-control";

const meta = {
  title: "Search/HomeHiddenControl",
  component: HomeHiddenControl,
  parameters: {
    layout: "centered",
  },
  tags: ["autodocs"],
  args: { onSearch: fn() },
} satisfies Meta<typeof HomeHiddenControl>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OneType: Story = {
  args: { settings: { hiddenKinds: ["document"], hiddenCount: 12 } },
};

export const SeveralTypes: Story = {
  args: {
    settings: { hiddenKinds: ["document", "webpage"], hiddenCount: 148 },
  },
};

export const OneItem: Story = {
  args: { settings: { hiddenKinds: ["document"], hiddenCount: 1 } },
};

/** Nothing hidden: the control renders nothing */
export const NothingHidden: Story = {
  args: { settings: { hiddenKinds: [], hiddenCount: 0 } },
};
