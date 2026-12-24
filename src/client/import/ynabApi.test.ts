import { afterEach, describe, expect, it, vi } from "vitest";
import { type YnabError, ynabPlans } from "./ynabApi";

const answer = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status })),
  );
const problem = () =>
  ynabPlans("made-up-token").then(
    () => null,
    (error: unknown) => error as YnabError,
  );

afterEach(() => vi.unstubAllGlobals());

describe("what YNAB answers", () => {
  it.each([
    ["subscription_lapsed", /subscription has ended/],
    ["trial_expired", /trial has ended/],
    ["email_unconfirmed", /confirm your email/],
    ["data_limit_reached", /too much data/],
    ["something_new", /^YNAB refused to share your plans/],
  ])("says why it refused: %s", async (name, message) => {
    answer(403, { error: { id: "403", name } });
    expect(await problem()).toMatchObject({ message: expect.stringMatching(message), needsToken: false });
  });

  it("asks for another token only when that would help", async () => {
    answer(401, { error: { id: "401", name: "unauthorized" } });
    expect(await problem()).toMatchObject({
      message: expect.stringMatching(/didn't accept that token/),
      needsToken: true,
    });
    answer(403, { error: { id: "403", name: "unauthorized_scope" } });
    expect(await problem()).toMatchObject({ needsToken: true });
    answer(429, "");
    expect(await problem()).toMatchObject({
      message: expect.stringMatching(/200 requests an hour/),
      needsToken: false,
    });
  });

  it("copes with a refusal that isn't YNAB's usual answer, and with no answer", async () => {
    answer(403, "<html>");
    expect(await problem()).toMatchObject({ message: expect.stringMatching(/^YNAB refused/) });
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    expect(await problem()).toMatchObject({ message: expect.stringMatching(/couldn't reach YNAB/) });
  });

  it("lists the plans, the last changed first", async () => {
    answer(200, {
      data: {
        plans: [
          { id: "a", name: "Old", last_modified_on: "2020-01-05T00:00:00Z" },
          { id: "b", name: "New", last_modified_on: "2026-12-14T00:00:00Z" },
          { id: "c", name: "Never" },
        ],
      },
    });
    expect((await ynabPlans("made-up-token")).map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
});
