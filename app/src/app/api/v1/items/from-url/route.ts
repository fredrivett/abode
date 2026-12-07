import { type NextRequest, NextResponse } from "next/server";
import type { Principal } from "@/lib/auth/authenticate-request";
import { authedRoute, publicRoute } from "@/lib/http/authed-route";
import { preflight } from "@/lib/http/cors";
import { dailyLimitResponse } from "@/lib/http/daily-limit";
import { captureAttribution } from "@/lib/items/capture-source";
import { createItemFromUrl, InvalidUrlError } from "@/lib/items/from-url";
import { createLogger } from "@/lib/logger.server";
import { captureServerException } from "@/lib/posthog-server";
import { guardDailyLimit } from "@/lib/usage-limits";

const log = createLogger("api/v1/items/from-url");

// Cross-origin preflight for the browser extension (and future first-party
// clients). Bearer-authed, so no credentials are involved — see lib/http/cors.
function handleOPTIONS(request: NextRequest) {
  return preflight(request);
}

async function handlePOST(
  request: NextRequest,
  { principal }: { principal: Principal },
): Promise<NextResponse> {
  try {
    const user = principal.user;

    // Durable per-user daily cap (each URL import = several paid AI calls).
    const guard = await guardDailyLimit(user.id, "ingestion");
    if (!guard.ok) {
      return dailyLimitResponse(guard.check.retryAfterSeconds);
    }

    const body = await request.json();
    const { url, source, html, allowDuplicate } = body;

    if (!url || typeof url !== "string") {
      return NextResponse.json({ message: "URL is required" }, { status: 400 });
    }

    try {
      const { captureSource, personalAccessTokenId } = captureAttribution(
        principal,
        source,
      );
      const item = await createItemFromUrl({
        userId: user.id,
        url,
        source: captureSource,
        personalAccessTokenId,
        // Optional extension-captured rendered DOM. createItemFromUrl decides
        // whether it's a usable capture (document-shaped, within the size cap)
        // and otherwise falls back to a server-side fetch.
        html: typeof html === "string" ? html : undefined,
        allowDuplicate: allowDuplicate === true,
      });
      // An already-saved link returns that item (`duplicate: true`), not a new one
      return NextResponse.json(item, { status: item.duplicate ? 200 : 201 });
    } catch (error) {
      if (error instanceof InvalidUrlError) {
        return NextResponse.json(
          { message: "Invalid URL format" },
          { status: 400 },
        );
      }
      throw error;
    }
  } catch (error) {
    log.error({ error }, "Item creation from URL error");
    captureServerException(error, undefined, {
      route: "POST /api/v1/items/from-url",
    });
    return NextResponse.json(
      { message: "Internal server error" },
      { status: 500 },
    );
  }
}

export const OPTIONS = publicRoute(handleOPTIONS);
export const POST = authedRoute(
  { tokenScope: "write", cors: true },
  handlePOST,
);
