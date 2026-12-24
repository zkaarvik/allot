import { afterEach, describe, expect, it, vi } from "vitest";
import { GIVE_UP_AFTER_MS, type ReadProgress, type YnabError, ynabPlans, ynabPlanText } from "./ynabApi";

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

describe("reading a plan", () => {
  afterEach(() => vi.useRealTimers());

  /** YNAB, which says something only when told to. */
  function slowYnab() {
    let body!: ReadableStreamDefaultController<Uint8Array>;
    let answer!: () => void;
    vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({ start: (c) => void (body = c) });
      return new Promise((resolve, reject) => {
        answer = () => resolve(new Response(stream));
        signal!.addEventListener("abort", () => {
          reject(signal!.reason as Error);
          body.error(signal!.reason);
        });
      });
    });
    return { answer: () => answer(), send: (bytes: Uint8Array) => body.enqueue(bytes), end: () => body.close() };
  }
  const failure = (read: Promise<string>) =>
    read.then(
      () => null,
      (error: unknown) => error as Error,
    );

  it("says what it's waiting for and how much has arrived, also with a letter cut in two", async () => {
    const ynab = slowYnab();
    const seen: ReadProgress[] = [];
    const read = ynabPlanText("made-up-token", "p", { onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([{ stage: "waiting" }]);
    const bytes = new TextEncoder().encode("Café");
    ynab.answer();
    ynab.send(bytes.slice(0, 4));
    ynab.send(bytes.slice(4));
    ynab.end();
    expect(await read).toBe("Café");
    expect(seen.slice(1)).toEqual([
      { stage: "downloading", bytes: 4 },
      { stage: "downloading", bytes: 5 },
    ]);
  });

  it("gives up only after hearing nothing for a while, and says YNAB was slow, not the connection", async () => {
    vi.useFakeTimers();
    const ynab = slowYnab();
    const failed = failure(ynabPlanText("made-up-token", "p"));
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS - 1000);
    ynab.answer();
    ynab.send(new Uint8Array([65]));
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS - 1000);
    ynab.send(new Uint8Array([65]));
    await vi.advanceTimersByTimeAsync(GIVE_UP_AFTER_MS);
    expect(await failed).toMatchObject({ message: expect.stringMatching(/^YNAB took too long/) });
  });

  it("stops when cancelled, which isn't a problem with YNAB", async () => {
    slowYnab();
    const person = new AbortController();
    const failed = failure(ynabPlanText("made-up-token", "p", { signal: person.signal }));
    person.abort();
    expect(await failed).toMatchObject({ name: "AbortError" });
  });
});
