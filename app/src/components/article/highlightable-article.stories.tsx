import type { Meta, StoryObj } from "@storybook/nextjs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { highlightsQueryKey } from "@/lib/highlights/use-highlights";
import { ARTICLE_PROSE_CLASS } from "./article-prose";
import { HighlightableArticle } from "./highlightable-article";

const STORY_ITEM_ID = "story-highlightable-article";

const PARAGRAPHS = [
  "The light was already going by the time we reached the harbour. The boats had come in and the nets lay drying along the wall, and nobody seemed in a hurry to be anywhere else.",
  "We sat at the end of the jetty and talked about nothing much until the lamps came on behind us. Somewhere a radio was playing, and the water slapped against the stones in no particular rhythm.",
  "Morning came in grey. The town was quieter than it had been the night before, and the first ferry left half empty.",
];

const CONTENT = PARAGRAPHS.join("\n\n");
// The rendered paragraphs sit side by side in the article's text
const TEXT = PARAGRAPHS.join("");

function highlight(id: string, text: string) {
  const startOffset = TEXT.indexOf(text);
  return {
    id,
    itemId: STORY_ITEM_ID,
    startOffset,
    endOffset: startOffset + text.length,
    text,
    note: null,
    createdAt: new Date("2026-10-01T09:00:00.000Z"),
    updatedAt: new Date("2026-10-01T09:00:00.000Z"),
  };
}

const HIGHLIGHTS = [
  highlight("hl-harbour", "nobody seemed in a hurry to be anywhere else"),
  highlight(
    "hl-jetty",
    "talked about nothing much until the lamps came on behind us. Somewhere a radio was playing",
  ),
  highlight("hl-grey", "Morning came in grey."),
];

// Seed the highlights so the article never hits the network
function withHighlights(highlights = HIGHLIGHTS) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(highlightsQueryKey(STORY_ITEM_ID), highlights);
  return client;
}

// An article's text with saved highlights painted as marker ink
const meta = {
  title: "Article/HighlightableArticle",
  component: HighlightableArticle,
  tags: ["autodocs"],
  args: {
    itemId: STORY_ITEM_ID,
    content: CONTENT,
    className: ARTICLE_PROSE_CLASS,
  },
  decorators: [
    (Story, { parameters }) => (
      <QueryClientProvider client={withHighlights(parameters.highlights)}>
        <div className="mx-auto max-w-xl p-6">
          <Story />
        </div>
      </QueryClientProvider>
    ),
  ],
} satisfies Meta<typeof HighlightableArticle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

// Jumping to a highlight sweeps its ink in again, line by line, and lets it dry
export const Redrawn: Story = {
  args: { scrollToHighlightId: "hl-jetty" },
};

// A data table as article capture stores it, too wide for a narrow screen
export const Table: Story = {
  parameters: { highlights: [] },
  args: {
    content: [
      PARAGRAPHS[0],
      `<table><thead><tr><th>Boat</th><th>Built</th><th>Home port</th><th>Crew</th><th>Catch</th></tr></thead><tbody>${[
        ["Morning Star", "1962", "Newhaven", "4", "Mackerel, herring"],
        ["Grey Lady", "1978", "Hastings", "3", "Sole, plaice"],
        ["Second Wind", "1991", "Rye", "2", "Scallops"],
      ]
        .map(
          ([boat, ...cells]) =>
            `<tr><th scope="row">${boat}</th>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`,
        )
        .join("")}</tbody></table>`,
      PARAGRAPHS[2],
    ].join("\n\n"),
  },
};
