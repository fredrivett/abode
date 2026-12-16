import { ItemKind } from "@prisma/client";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { Principal } from "@/lib/auth/authenticate-request";
import db from "@/lib/db";
import { authedRoute } from "@/lib/http/authed-route";
import { zodErrorResponse } from "@/lib/http/zod-error";
import { getHomeHiddenKinds } from "@/lib/items/home-feed";
import { createLogger } from "@/lib/logger.server";
import { captureServerException } from "@/lib/posthog-server";

const log = createLogger("api/v1/user/home-feed");

const updateSchema = z.object({
  hiddenKinds: z.array(z.nativeEnum(ItemKind)),
});

/**
 * GET /api/v1/user/home-feed
 * The item kinds the user hid from their home grid, and how many items those
 * rules hide. Search and rooms still show the hidden items.
 */
async function handleGET(
  _request: NextRequest,
  { principal }: { principal: Principal },
) {
  try {
    const { user } = principal;
    const hiddenKinds = await getHomeHiddenKinds(user.id);
    const hiddenCount =
      hiddenKinds.length === 0
        ? 0
        : await db.item.count({
            where: { userId: user.id, kind: { in: hiddenKinds } },
          });
    return NextResponse.json({ hiddenKinds, hiddenCount });
  } catch (error) {
    log.error({ error }, "Failed to load home feed settings");
    captureServerException(error, undefined, {
      route: "GET /api/v1/user/home-feed",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

/** PATCH /api/v1/user/home-feed — replaces the hidden kinds */
async function handlePATCH(
  request: NextRequest,
  { principal }: { principal: Principal },
) {
  try {
    const { user } = principal;
    const body = await request.json().catch(() => ({}));
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return zodErrorResponse(parsed.error);

    const hiddenKinds = [...new Set(parsed.data.hiddenKinds)];
    await db.user.update({
      where: { id: user.id },
      data: { homeHiddenKinds: hiddenKinds },
    });
    return NextResponse.json({ hiddenKinds });
  } catch (error) {
    log.error({ error }, "Failed to update home feed settings");
    captureServerException(error, undefined, {
      route: "PATCH /api/v1/user/home-feed",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

export const GET = authedRoute({ credentials: "session" }, handleGET);
export const PATCH = authedRoute({ credentials: "session" }, handlePATCH);
