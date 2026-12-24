import type { Context } from "hono";
import type { ClientErrorStatusCode, ServerErrorStatusCode } from "hono/utils/http-status";

/** The one error shape every API route returns (technical design §8). */
export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

/** Only error statuses, so the typed client can tell an error response from a successful one. */
export type ErrorStatus = Exclude<ClientErrorStatusCode | ServerErrorStatusCode, 418 | 421>;

export function apiError<S extends ErrorStatus>(
  c: Context,
  status: S,
  code: string,
  message: string,
  details?: unknown,
) {
  return c.json<ApiError, S>({ error: details === undefined ? { code, message } : { code, message, details } }, status);
}
