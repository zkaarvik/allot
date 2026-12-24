import { describe, expect, it } from "vitest";
import { ApiError, call, SERVER_STOPPED } from "./api";

// call() only needs a promise of a Response; the typed client's extra fields aren't used.
const respond = (body: string, status: number, contentType: string) =>
  call(Promise.resolve(new Response(body, { status, headers: { "Content-Type": contentType } })) as never);

async function errorFrom(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("Expected the call to fail.");
}

describe("call", () => {
  it("returns the data of a successful response", async () => {
    await expect(respond(JSON.stringify({ ok: true }), 200, "application/json")).resolves.toEqual({ ok: true });
  });

  it("keeps the API's own error code and message", async () => {
    const err = await errorFrom(
      respond(JSON.stringify({ error: { code: "unknown_user", message: "Not a member." } }), 403, "application/json"),
    );
    expect(err).toMatchObject({ status: 403, code: "unknown_user", message: "Not a member." });
  });

  it("says when the daily limit ends in this device's own time, not UTC", async () => {
    const error = {
      code: "daily_limit",
      message: "It works again after midnight UTC.",
      details: { resumesAt: Date.UTC(2026, 11, 23) },
    };
    const err = await errorFrom(respond(JSON.stringify({ error }), 503, "application/json"));
    expect(err.message).toMatch(/works again after \d{1,2}:\d{2} [ap]\.m\.$/u);
  });

  it("reports Cloudflare's own error page as a stopped request to retry", async () => {
    const err = await errorFrom(respond("<html>Error 1102: Worker exceeded resource limits</html>", 503, "text/html"));
    expect(err).toMatchObject({ status: 503, code: SERVER_STOPPED });
    expect(err.message).toContain("Try again");
  });
});
