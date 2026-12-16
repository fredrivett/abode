/// <reference types="vitest/globals" />
import { resetTestDatabase } from "@app/vitest.setup.db";

const USER = "550e8400-e29b-41d4-a716-4466554400d1";

describe("home feed filter", () => {
  beforeEach(async () => {
    await resetTestDatabase();
    const { write } = await import("@/lib/db");
    await write.user.create({ data: { id: USER, email: "home@example.com" } });
  });

  it("leaves out hidden kinds but keeps items with no kind yet", async () => {
    const { write } = await import("@/lib/db");
    const { getHomeHiddenKinds, homeFeedWhere } = await import(
      "@/lib/items/home-feed"
    );
    for (const kind of ["document", "image", "note", null] as const) {
      await write.item.create({
        data: { userId: USER, kind, title: kind ?? "processing" },
      });
    }
    await write.user.update({
      where: { id: USER },
      data: { homeHiddenKinds: ["document", "note"] },
    });

    const hidden = await getHomeHiddenKinds(USER);
    const shown = await write.item.findMany({
      where: { userId: USER, ...homeFeedWhere(hidden) },
      select: { title: true },
      orderBy: { title: "asc" },
    });

    expect(hidden).toEqual(["document", "note"]);
    // A plain `kind NOT IN (...)` would drop the kindless item too (NULL never matches)
    expect(shown.map(({ title }) => title)).toEqual(["image", "processing"]);
  });

  it("defaults to hiding nothing", async () => {
    const { getHomeHiddenKinds, homeFeedWhere } = await import(
      "@/lib/items/home-feed"
    );

    const hidden = await getHomeHiddenKinds(USER);

    expect(hidden).toEqual([]);
    expect(homeFeedWhere(hidden)).toEqual({});
  });
});
