import { type ClientResponse, DetailedError, hc, parseResponse } from "hono/client";
import type { AppType } from "../../worker/app";
import { ApiError } from "./apiError";
import { connectedFetch } from "./connection";

export { ApiError };

/** Typed API client (technical design §8). Paths, inputs and responses are checked against the Worker. */
export const api = hc<AppType>("/", { fetch: connectedFetch }).api;

/** The code for a request Cloudflare stopped before the Worker answered (for example, out of CPU time). */
export const SERVER_STOPPED = "server_stopped";

/** The daily limit's message with the time in this device's zone. The server doesn't know the zone: its database is what stopped. */
function dailyLimitMessage(message: string | undefined, details: unknown): string {
  const at = (details as { resumesAt?: unknown } | undefined)?.resumesAt;
  if (typeof at !== "number") return message ?? "Allot has used up Cloudflare's daily limit for its database.";
  const time = new Intl.DateTimeFormat("en-CA", { hour: "numeric", minute: "2-digit" }).format(at);
  // "4:00 p.m." brings the sentence's period.
  return `Allot has used up Cloudflare's daily limit for its database. It works again after ${time}`;
}

/**
 * Sends a request and returns the successful response's data, typed from the Worker's route.
 * A failed request throws an ApiError carrying the API's error code and message.
 */
export async function call<T extends ClientResponse<unknown>>(request: Promise<T>) {
  try {
    return await parseResponse(request);
  } catch (err) {
    if (err instanceof DetailedError) {
      const body = err.detail as
        | { data?: { error?: { code?: string; message?: string; details?: unknown } } }
        | undefined;
      const status = typeof err.statusCode === "number" ? err.statusCode : 0;
      const apiError = body?.data?.error;
      if (!apiError?.code && status >= 500) {
        // Cloudflare's own error page, not ours: usually the Worker ran out of CPU time on the free
        // plan (technical design §19.1). Requests are safe to repeat, so offer a retry.
        throw new ApiError(status, SERVER_STOPPED, "Allot's server stopped before it finished. Try again.");
      }
      throw new ApiError(
        status,
        apiError?.code ?? "unknown",
        apiError?.code === "daily_limit"
          ? dailyLimitMessage(apiError.message, apiError.details)
          : (apiError?.message ?? `The request failed with status ${status}.`),
        apiError?.details,
      );
    }
    // Refused before it was sent: offline, or signed out.
    if (err instanceof ApiError) throw err;
    throw new ApiError(0, "network", "Allot couldn't reach the server. Check your connection.");
  }
}
