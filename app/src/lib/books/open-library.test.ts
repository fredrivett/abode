import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSafeFetch } = vi.hoisted(() => ({ mockSafeFetch: vi.fn() }));
vi.mock("@/lib/http/safe-fetch", () => ({ safeFetch: mockSafeFetch }));

import { lookupOpenLibraryBook } from "./open-library";

const ISBN = "1847940323";

/** Serve Open Library's two views of the same book */
function serve(views: { details: object; data?: object }) {
  mockSafeFetch.mockImplementation(async (url: string) =>
    Response.json(url.includes("jscmd=details") ? views.details : views.data),
  );
}

beforeEach(() => {
  mockSafeFetch.mockReset();
});

describe("lookupOpenLibraryBook", () => {
  it("returns the edition's details, with the subtitle in the title", async () => {
    serve({
      details: {
        [`ISBN:${ISBN}`]: {
          details: {
            title: "Switch",
            subtitle: "How to Change Things When Change Is Hard",
            authors: [{ name: "Chip Heath" }, { name: "Dan Heath" }],
            publishers: ["Random House"],
            publish_date: "2011",
            number_of_pages: 320,
          },
        },
      },
      // Lists narrators and translators too, so it must not win
      data: { [`ISBN:${ISBN}`]: { authors: [{ name: "A Narrator" }] } },
    });

    expect(await lookupOpenLibraryBook(ISBN)).toEqual({
      title: "Switch: How to Change Things When Change Is Hard",
      authors: ["Chip Heath", "Dan Heath"],
      publisher: "Random House",
      publishedAt: new Date("2011-01-01T00:00:00.000Z"),
      pageCount: 320,
    });
  });

  it("takes the authors from the work when the edition has none", async () => {
    serve({
      details: { [`ISBN:${ISBN}`]: { details: { title: "Switch" } } },
      data: { [`ISBN:${ISBN}`]: { authors: [{ name: "Chip Heath" }] } },
    });

    expect(await lookupOpenLibraryBook(ISBN)).toEqual({
      title: "Switch",
      authors: ["Chip Heath"],
      publisher: null,
      publishedAt: null,
      pageCount: null,
    });
  });

  it("returns null for an ISBN it doesn't know", async () => {
    serve({ details: {} });
    expect(await lookupOpenLibraryBook(ISBN)).toBeNull();
  });

  it("throws when the lookup fails, so an outage isn't read as no record", async () => {
    mockSafeFetch.mockResolvedValue(new Response("", { status: 503 }));
    await expect(lookupOpenLibraryBook(ISBN)).rejects.toThrow("503");
  });
});
