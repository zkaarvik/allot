import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapYnabPlan } from "../../domain/ynab/map";
import { packFigures } from "../../domain/ynab/packFigures";
import { ynabTestPlan } from "../../domain/ynab/testPlan";
import { setConnection } from "../lib/connection";
import { runUpdate } from "./runUpdate";

describe("runUpdate, from a file", () => {
  /** YNAB's count of changes as of the last update, which the Worker keeps. */
  let lastUpdate: number | null;
  /** The counts sent with the updates it stored. */
  let stored: (number | undefined)[];

  beforeEach(() => {
    [lastUpdate, stored] = [10, []];
    setConnection("online");
    const mapped = mapYnabPlan(ynabTestPlan(), { planId: "p1", currency: "CAD", kinds: {} });
    if (!mapped.ok) throw new Error(JSON.stringify(mapped.errors));
    const figures = packFigures(mapped.plan.ynab);
    // A plan with nothing in it but its accounts, so any file has something to add.
    const accounts = mapped.plan.accounts.map((a) => [a.id, a.ynabId, a.name, a.kind, 1, 0, a.sort, 0]);
    const lists = "groups categories payees scheduled scheduledLines assignments monthNotes planMonths categoryMonths";
    const none = Object.fromEntries(lists.split(" ").map((list) => [list, []]));
    /** The plan's rows come as plain text. */
    const text = (rows: object) => new Response(JSON.stringify({ revision: 1, ...rows }));
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const path = new URL(input, "https://allot.test").pathname.split("/").at(-1)!;
      if (path === "plan")
        return text({ serverKnowledge: lastUpdate, figures: JSON.parse(figures), accounts, ...none });
      if (path === "transactions") return text({ transactions: [] });
      if (path === "lines") return text({ lines: [] });
      const { finish } = JSON.parse(init!.body as string) as { finish: { serverKnowledge?: number } | null };
      if (finish) stored.push(finish.serverKnowledge);
      return Response.json({ revision: 2 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const update = (serverKnowledge: number, asksIfOlder = true) =>
    runUpdate(
      "p1",
      { plan: ynabTestPlan(), serverKnowledge },
      { currency: "CAD", currentMonth: "2026-12", asksIfOlder },
    );

  it("asks before one older than the last update changes anything, saying what it would do", async () => {
    const result = await update(9);
    expect(result).toMatchObject({ status: "older", counts: { removed: 0 } });
    expect(result.status === "older" && result.counts.added).toBeGreaterThan(0);
    expect(stored).toEqual([]);
  });

  it("goes ahead once that's agreed to, and the file's count is the one kept", async () => {
    expect(await update(9, false)).toMatchObject({ status: "done" });
    expect(stored).toEqual([9]);
  });

  it.each([
    ["as new as the last update", 10, 10],
    ["newer", 11, 10],
    ["on a plan last updated before the count was kept", 9, null],
  ])("doesn't ask about one %s", async (_, file, last) => {
    lastUpdate = last;
    expect(await update(file)).toMatchObject({ status: "done" });
    expect(stored).toEqual([file]);
  });
});
