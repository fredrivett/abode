import { PostHog } from "posthog-node";
import { isDevelopment } from "@/env";

// Uses process.env directly instead of @/env.server to avoid the "server-only"
// import, which would prevent Trigger.dev tasks from importing this module.
let posthogClient: PostHog | null = null;

/**
 * Returns the singleton PostHog client for server-side analytics.
 *
 * Returns `null` in development or when the API key is missing.
 * Configured with immediate flushing to avoid lost events in short-lived
 * server functions.
 */
export function getPostHogClient() {
  if (isDevelopment) {
    return null;
  }

  if (!posthogClient) {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    if (!key) {
      return null;
    }

    posthogClient = new PostHog(key, {
      host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
      // Because server-side functions in Next.js can be short-lived,
      // we set flushAt to 1 and flushInterval to 0 to ensure events are sent immediately
      flushAt: 1,
      flushInterval: 0,
    });
  }
  return posthogClient;
}

/**
 * Sends an exception to PostHog for server-side error tracking.
 *
 * No-ops silently when the PostHog client is unavailable.
 */
export function captureServerException(
  error: unknown,
  distinctId?: string,
  additionalProperties?: Record<string, unknown>,
): void {
  const client = getPostHogClient();
  if (!client) return;

  client.captureException(error, distinctId, {
    ...additionalProperties,
    // Tag last so the build SHA can't be overridden by a caller's properties.
    build_sha: process.env.NEXT_PUBLIC_BUILD_SHA,
  });
}

// posthog-node's own request timeout and retries can outlast this many times
// over; a stalled PostHog must not hold a finished task open
const FLUSH_TIMEOUT_MS = 5_000;

/**
 * Sends every queued event, including exceptions still being built. Never
 * throws and gives up after `FLUSH_TIMEOUT_MS`: analytics delivery must not
 * fail or stall the work that reported it.
 *
 * `captureServerException` returns before anything is sent, so a process that
 * ends right after it (a Trigger attempt) drops the event unless this runs.
 */
export async function flushPostHog(): Promise<void> {
  if (!posthogClient) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      posthogClient.flush(),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, FLUSH_TIMEOUT_MS);
      }),
    ]);
  } catch {
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Flushes pending events and shuts down the PostHog client.
 */
export async function shutdownPostHog() {
  if (posthogClient) {
    await posthogClient.shutdown();
  }
}
