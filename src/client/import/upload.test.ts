import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { setConnection } from "../lib/connection";
import type { SavedUpload } from "./savedUpload";
import { canCarryOn, sendUpload, UploadPaused, type UploadProgress } from "./upload";

describe("canCarryOn", () => {
  it.each([
    [0, "network"],
    [0, "signed_out"],
    [503, "server_stopped"],
    [409, "plan_busy"],
    [409, "import_out_of_order"],
  ])("is worth it after %i %s", (status, code) => {
    expect(canCarryOn(new ApiError(status, code, "Stopped."))).toBe(true);
  });

  it.each([
    [422, "invalid_input"],
    [422, "import_incomplete"],
    [409, "import_replaced"],
  ])("isn't after %i %s, which would only happen again", (status, code) => {
    expect(canCarryOn(new ApiError(status, code, "Stopped."))).toBe(false);
  });
});

describe("sendUpload", () => {
  const upload = {
    uploadId: "u1",
    ynabPlanName: "Household",
    requests: [
      { path: "accounts", body: { accounts: [] }, writes: 10 },
      { path: "payees", body: { payees: [] }, writes: 20 },
      { path: "transactions", body: { transactions: [] }, writes: 70 },
    ],
    finish: { expected: {}, figures: "{}" },
  } as unknown as SavedUpload;

  /** The Worker, as far as an upload sees it: it keeps the place, and says what to send next. Null once the import ended. */
  let position: number | null;
  let uploadId: string;
  /** The changes that reached it, by path. */
  let arrived: string[];
  /** Problems to answer with instead, in turn, for the path given. `lost`: it's done, but the answer never arrives. */
  let problems: { path: string; answer: "dropped" | "lost" | Response }[];

  const refusal = (status: number, code: string, details?: unknown) =>
    Response.json({ error: { code, message: "Refused.", details } }, { status });

  beforeEach(() => {
    [position, uploadId, arrived, problems] = [0, "u1", [], []];
    setConnection("online");
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const path = new URL(input, "https://allot.test").pathname.split("/").at(-1)!;
      if (init?.method !== "POST")
        return Response.json({
          upload: position === null ? null : { uploadId, position },
          import: position === null ? {} : null,
        });
      const problem = problems[0]?.path === path ? problems.shift()!.answer : null;
      if (problem === "dropped") throw new TypeError("Failed to fetch");
      if (problem instanceof Response) return problem;
      if (position === null) return refusal(409, "import_replaced");
      arrived.push(path);
      position = path === "finish" ? null : position + 1;
      if (problem === "lost") throw new TypeError("Failed to fetch");
      return Response.json({ position });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Sends it, without waiting out the pauses between tries. Answers the error that stopped it, or null. */
  async function send(signal = new AbortController().signal, onProgress: (p: UploadProgress) => void = () => {}) {
    const ended = sendUpload("p1", upload, signal, onProgress).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.runAllTimersAsync();
    return ended;
  }

  it("clears the plan, sends each request in order, and finishes", async () => {
    const progress: UploadProgress[] = [];
    expect(await send(undefined, (p) => progress.push(p))).toBeNull();
    expect(arrived).toEqual(["clear", "accounts", "payees", "transactions", "finish"]);
    expect(progress.map((p) => [p.stage, p.done])).toEqual([
      ["clear", 0],
      ["accounts", 0],
      ["payees", 10],
      ["transactions", 30],
      ["finish", 100],
    ]);
  });

  it("carries on from the server's place, without sending again what has arrived", async () => {
    position = 3;
    expect(await send()).toBeNull();
    expect(arrived).toEqual(["transactions", "finish"]);
  });

  it("waits for the next day at the daily limit, then carries on from there", async () => {
    problems = [{ path: "transactions", answer: refusal(409, "import_paused", { resumesAt: 1234 }) }];
    const paused = await send();
    expect(paused).toBeInstanceOf(UploadPaused);
    expect(paused).toMatchObject({ resumesAt: 1234, ownLimit: true });
    expect(await send()).toBeNull();
    expect(arrived).toEqual(["clear", "accounts", "payees", "transactions", "finish"]);
  });

  it("tells Cloudflare's own limit from Allot's, which can be turned off", async () => {
    problems = [{ path: "payees", answer: refusal(429, "daily_limit", { resumesAt: 1234 }) }];
    expect(await send()).toMatchObject({ resumesAt: 1234, ownLimit: false });
  });

  it("tries again when the connection drops for a moment, or the server stops", async () => {
    problems = [
      { path: "payees", answer: "dropped" },
      { path: "transactions", answer: new Response("Error 1102", { status: 503 }) },
    ];
    expect(await send()).toBeNull();
    expect(arrived).toEqual(["clear", "accounts", "payees", "transactions", "finish"]);
  });

  it("doesn't try again after a refusal", async () => {
    problems = [{ path: "payees", answer: refusal(422, "invalid_input") }];
    expect(await send()).toMatchObject({ code: "invalid_input" });
    expect(arrived).toEqual(["clear", "accounts"]);
  });

  it("sends nothing when another import has taken its place", async () => {
    uploadId = "u2";
    expect(await send()).toMatchObject({ code: "import_replaced" });
    expect(arrived).toEqual([]);
  });

  it("counts as finished when only the last answer was lost, now or before the page was opened again", async () => {
    problems = [{ path: "finish", answer: "lost" }];
    expect(await send()).toBeNull();
    expect(position).toBeNull();
    expect(await send()).toBeNull();
    expect(arrived.filter((path) => path === "finish")).toHaveLength(1);
  });

  it("stops after the request being sent when the page is left", async () => {
    const page = new AbortController();
    expect(await send(page.signal, (p) => p.stage === "payees" && page.abort())).toBeNull();
    expect(arrived).toEqual(["clear", "accounts", "payees"]);
  });
});
