import type { Meta, StoryObj } from "@storybook/nextjs";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { previewKey } from "@/lib/scanner/pages";
import { ScannerReview } from "./scanner-review";
import { samplePages } from "./scanner-review.fixtures";

const three = samplePages(3);
const noop = () => {};

const meta = {
  title: "Scanner/ScannerReview",
  component: ScannerReview,
  parameters: { layout: "fullscreen" },
  tags: ["autodocs"],
  decorators: [
    (Story) => (
      <div className="h-[760px] w-[390px]">
        <Story />
      </div>
    ),
  ],
  args: {
    pages: three.pages,
    previews: three.previews,
    failedPreviews: new Set(),
    onRetryPreview: noop,
    activeId: three.pages[0].id,
    flight: null,
    saving: false,
    onActiveChange: noop,
    onFlightEnd: noop,
    onAddPage: noop,
    canAddPage: true,
    onRetake: noop,
    onDelete: noop,
    onRotate: noop,
    onFilterChange: noop,
    onMove: noop,
    onCancel: noop,
    onSave: noop,
  },
} satisfies Meta<typeof ScannerReview>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Several scanned pages, first one active */
export const MultiplePages: Story = {};

export const SinglePage: Story = {
  args: (() => {
    const one = samplePages(1);
    return {
      pages: one.pages,
      previews: one.previews,
      activeId: one.pages[0].id,
    };
  })(),
};

/** A page whose preview is still rendering */
export const Rendering: Story = { args: { previews: new Map() } };

/** Rendering the page failed — offers a retry */
export const RenderFailed: Story = {
  args: {
    previews: new Map(),
    failedPreviews: new Set(three.pages.map((page) => previewKey({ page }))),
  },
};

export const Saving: Story = { args: { saving: true } };

const mixed = samplePages(3, [980, 760, 594]);

/**
 * Arrange with pages of different proportions: every card keeps one size, so
 * the number/arrow rows line up. Also runs in WebKit (`test:storybook:webkit`),
 * where a tall scan once stretched its card
 */
export const ArrangeMixedProportions: Story = {
  args: {
    pages: mixed.pages,
    previews: mixed.previews,
    activeId: mixed.pages[0].id,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Arrange" }));
    const cards = mixed.pages.map((_, i) =>
      canvas.getByRole("button", { name: `Open page ${i + 1}` }),
    );
    await waitFor(() => {
      for (const card of cards) {
        expect(card.querySelector("img")?.complete).toBe(true);
      }
    });
    // 3:4 cards, whatever the proportions of the page inside
    for (const card of cards) {
      expect(card.getBoundingClientRect().height).toBeCloseTo(
        (card.getBoundingClientRect().width * 4) / 3,
        0,
      );
    }
  },
};
