import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type BudgetState,
  fundedShare,
  type EngineAccount,
  type EngineAssignment,
  type EngineCategory,
  type EngineLine,
  type EngineSum,
  monthBefore,
  type PlanData,
  rebuild,
  recalculateFrom,
  waitingForAJob,
} from "./budget";
import { type Cents, cents } from "./money";
import { type Month, monthRange } from "./months";

// Made-up plan: two cash accounts, two cards (budget accounts like chequing), one tracking account.
const accounts: EngineAccount[] = [
  { id: "chq", onBudget: true },
  { id: "sav", onBudget: true },
  { id: "bmo", onBudget: true },
  { id: "visa", onBudget: true },
  { id: "tfsa", onBudget: false },
];
const categories: EngineCategory[] = [
  { id: "income", role: "income" },
  { id: "groceries", role: "spending" },
  { id: "dining", role: "spending" },
  { id: "savings", role: "spending" },
];
const spendingIds = ["groceries", "dining", "savings"];

/** Each line is its own transaction, unless it's given one. */
let transactions = 0;
const line = (
  accountId: string,
  categoryId: string | null,
  month: Month,
  amount: number,
  betweenBudgetAccounts = false,
  transactionId = `t${++transactions}`,
): EngineLine => ({ transactionId, accountId, categoryId, month, amount: cents(amount), betweenBudgetAccounts });
const assign = (categoryId: string, month: Month, amount: number): EngineAssignment => ({
  categoryId,
  month,
  amount: cents(amount),
});
const plan = (lines: EngineLine[], assignments: EngineAssignment[] = []): PlanData => ({
  accounts,
  categories,
  lines,
  assignments,
});

function row(state: BudgetState, categoryId: string, month: Month) {
  const found = state.categoryMonths.find((r) => r.categoryId === categoryId && r.month === month);
  if (!found) throw new Error(`No row for ${categoryId} in ${month}.`);
  return found;
}
function waiting(state: BudgetState, data: PlanData, month: Month): Cents {
  const planMonth = state.planMonths.find((p) => p.month === month);
  if (!planMonth) throw new Error(`No plan row for ${month}.`);
  return waitingForAJob(planMonth, cents(data.assignments.reduce((sum, a) => sum + a.amount, 0)));
}

describe("fundedShare", () => {
  const share = (available: number, assigned: number, activity: number) =>
    fundedShare({ available: cents(available), assigned: cents(assigned), activity: cents(activity) });

  it("is the share of carried and assigned money still available", () => {
    expect(share(6380, 25000, -18620)).toBe(0.255);
    expect(share(54000, 18000, 0)).toBe(1);
  });

  it("is 0 for an empty or overspent category", () => {
    expect(share(0, 0, 0)).toBe(0);
    expect(share(-3842, 70000, -73842)).toBe(0);
  });

  it("is full when refunds push the money above what was assigned", () => {
    expect(share(13000, 10000, 3000)).toBe(1);
  });
});

describe("the money rules (product plan §4)", () => {
  it("puts income in Waiting for a job, not in a category", () => {
    const data = plan([line("chq", "income", "2026-12", 300000)]);
    const state = rebuild(data, "2026-12");
    expect(waiting(state, data, "2026-12")).toBe(300000);
    expect(row(state, "groceries", "2026-12").available).toBe(0);
  });

  it("rolls positive balances into next month with no limit", () => {
    const data = plan(
      [line("chq", "income", "2026-11", 50000), line("chq", "groceries", "2026-11", -4000)],
      [assign("groceries", "2026-11", 10000)],
    );
    const state = rebuild(data, "2027-02");
    expect(row(state, "groceries", "2026-11").available).toBe(6000);
    expect(row(state, "groceries", "2027-02").available).toBe(6000);
  });

  it("takes money assigned to a later month from Waiting for a job now", () => {
    const data = plan([line("chq", "income", "2026-11", 100000)], [assign("savings", "2026-12", 30000)]);
    const state = rebuild(data, "2026-12");
    expect(waiting(state, data, "2026-11")).toBe(70000);
    expect(row(state, "savings", "2026-11").available).toBe(0);
    expect(row(state, "savings", "2026-12").available).toBe(30000);
  });

  it("takes overspending from next month's Waiting for a job and resets the category", () => {
    const data = plan(
      [line("chq", "income", "2026-11", 100000), line("chq", "groceries", "2026-11", -15000)],
      [assign("groceries", "2026-11", 10000)],
    );
    const state = rebuild(data, "2026-12");
    const november = row(state, "groceries", "2026-11");
    expect(november.available).toBe(-5000);
    expect(november.overspent).toBe(5000);
    expect(waiting(state, data, "2026-11")).toBe(90000);
    expect(row(state, "groceries", "2026-12").available).toBe(0);
    expect(waiting(state, data, "2026-12")).toBe(85000);
  });

  it("returns a card refund to its category", () => {
    const data = plan(
      [line("visa", "dining", "2026-12", -9640), line("visa", "dining", "2026-12", 3000)],
      [assign("dining", "2026-12", 25000)],
    );
    expect(row(rebuild(data, "2026-12"), "dining", "2026-12").available).toBe(18360);
  });

  it("doesn't change the plan when a card is paid, even past what it owes", () => {
    const data = plan(
      [
        line("chq", "income", "2026-12", 100000),
        line("visa", "dining", "2026-12", -9640),
        line("chq", null, "2026-12", -20000, true),
        line("visa", null, "2026-12", 20000, true),
      ],
      [assign("dining", "2026-12", 25000)],
    );
    const state = rebuild(data, "2027-01");
    expect(row(state, "dining", "2026-12").available).toBe(15360);
    expect(waiting(state, data, "2026-12")).toBe(75000);
    expect(waiting(state, data, "2027-01")).toBe(75000);
  });

  it("counts a card's starting debt against Waiting for a job (§4.4)", () => {
    const data = plan([line("chq", "income", "2026-12", 50000), line("visa", "income", "2026-12", -120000)]);
    expect(waiting(rebuild(data, "2026-12"), data, "2026-12")).toBe(-70000);
  });

  it("lets Waiting for a job go below $0 when money is assigned ahead (D31)", () => {
    const data = plan([line("chq", "income", "2026-12", 10000)], [assign("savings", "2026-12", 30000)]);
    const state = rebuild(data, "2026-12");
    expect(waiting(state, data, "2026-12")).toBe(-20000);
    expect(row(state, "savings", "2026-12").available).toBe(30000);
  });

  it("ignores transfers between cash accounts", () => {
    const data = plan([line("chq", null, "2026-12", -50000, true), line("sav", null, "2026-12", 50000, true)]);
    const state = rebuild(data, "2026-12");
    expect(waiting(state, data, "2026-12")).toBe(0);
    expect(state.categoryMonths.every((r) => r.available === 0)).toBe(true);
    expect(state.planMonths[0]?.uncategorised).toBe(0);
  });

  it("counts a transfer to a tracking account as spending in its category", () => {
    const data = plan(
      [line("chq", "savings", "2026-12", -50000), line("tfsa", null, "2026-12", 50000)],
      [assign("savings", "2026-12", 50000)],
    );
    expect(row(rebuild(data, "2026-12"), "savings", "2026-12").available).toBe(0);
  });

  describe("Needs a category (D19)", () => {
    const data = plan([
      line("chq", "income", "2026-11", 100000),
      line("chq", null, "2026-11", -1899),
      line("visa", null, "2026-11", -2000),
    ]);
    const state = rebuild(data, "2027-01");
    const november = state.planMonths.find((p) => p.month === "2026-11");

    it("holds lines without a category, without changing Waiting for a job during the month", () => {
      expect(november?.uncategorised).toBe(-3899);
      expect(november?.uncategorisedAvailable).toBe(-3899);
      expect(waiting(state, data, "2026-11")).toBe(100000);
    });

    it("takes what's left at month end from next month's Waiting for a job, then starts again at $0", () => {
      const december = state.planMonths.find((p) => p.month === "2026-12");
      expect(december?.overspentIn).toBe(3899);
      expect(december?.uncategorisedAvailable).toBe(0);
      expect(waiting(state, data, "2026-12")).toBe(96101);
      expect(waiting(state, data, "2027-01")).toBe(96101);
    });

    it("counts a transaction once, however many of its lines need a category, and no transfers", () => {
      const counted = plan([
        line("chq", null, "2026-11", -500, false, "split"),
        line("chq", null, "2026-11", -700, false, "split"),
        line("visa", null, "2026-11", -100),
        line("chq", "groceries", "2026-11", -300),
        line("tfsa", null, "2026-11", 900),
        line("chq", null, "2026-11", -50000, true),
        line("sav", null, "2026-11", 50000, true),
      ]);
      expect(rebuild(counted, "2026-12").planMonths.map((p) => p.uncategorisedCount)).toEqual([2, 0]);
    });

    it("holds a transfer to a tracking account that has no category, like any other spending", () => {
      const moved = plan([
        line("chq", "income", "2026-11", 100000),
        line("chq", null, "2026-11", -20000),
        line("tfsa", null, "2026-11", 20000),
      ]);
      const months = rebuild(moved, "2026-12");
      expect(months.planMonths[0]).toMatchObject({ uncategorised: -20000, uncategorisedCount: 1 });
      expect(waiting(months, moved, "2026-12")).toBe(80000);
    });

    it("carries an uncategorized inflow forward until it's categorized", () => {
      const inflow = plan([line("chq", null, "2026-11", 5000)]);
      const months = rebuild(inflow, "2026-12").planMonths;
      expect(months.map((p) => p.uncategorisedAvailable)).toEqual([5000, 5000]);
      expect(waiting(rebuild(inflow, "2026-12"), inflow, "2026-12")).toBe(0);
    });
  });

  it("refuses to assign money to an income category", () => {
    expect(() => rebuild(plan([], [assign("income", "2026-12", 100)]), "2026-12")).toThrow("income category");
  });

  it("writes a row for every category in every month, even quiet ones", () => {
    const state = rebuild(plan([line("chq", "income", "2026-10", 100)]), "2026-12");
    expect(state.planMonths.map((p) => p.month)).toEqual(["2026-10", "2026-11", "2026-12"]);
    expect(state.categoryMonths).toHaveLength(3 * spendingIds.length);
  });
});

// ---- Property tests: random histories ----

const MONTHS = monthRange("2025-01", "2025-06");
const budgetAccounts = accounts.filter((a) => a.onBudget).map((a) => a.id);
const month = fc.constantFrom(...MONTHS);
const amount = fc.integer({ min: -60000, max: 60000 });

/** A line in a budget account, in a spending or income category or needing one. */
const ordinaryLine = fc
  .record({
    accountId: fc.constantFrom(...budgetAccounts),
    categoryId: fc.constantFrom<string | null>(...spendingIds, "income", null),
    month,
    amount,
  })
  .map((l) => [line(l.accountId, l.categoryId, l.month, l.amount)]);

/** Both sides of a transfer. The budget side of a transfer to or from a tracking account has a category, or needs one. */
const transfer = fc
  .record({
    from: fc.constantFrom(...accounts.map((a) => a.id)),
    to: fc.constantFrom(...accounts.map((a) => a.id)),
    month,
    amount: fc.integer({ min: 1, max: 60000 }),
    categoryId: fc.constantFrom<string | null>(...spendingIds, null),
  })
  .filter((t) => t.from !== t.to)
  .map((t) => {
    const crossesBudget = (t.from === "tfsa") !== (t.to === "tfsa");
    const category = (id: string) => (crossesBudget && id !== "tfsa" ? t.categoryId : null);
    return [
      line(t.from, category(t.from), t.month, -t.amount, !crossesBudget),
      line(t.to, category(t.to), t.month, t.amount, !crossesBudget),
    ];
  });

const assignment = fc
  .record({ categoryId: fc.constantFrom(...spendingIds), month, amount })
  .map((a) => assign(a.categoryId, a.month, a.amount));

const history = fc
  .record({
    lines: fc.array(fc.oneof(ordinaryLine, transfer), { minLength: 1, maxLength: 40 }),
    assignments: fc.array(assignment, { maxLength: 20 }),
  })
  .map((h) => plan(h.lines.flat(), h.assignments));

const LAST = MONTHS.at(-1) as Month;

/** Everything `recalculateFrom` needs: the data from `from` on, and the stored rows of the month before. */
function incremental(data: PlanData, stored: BudgetState, from: Month): BudgetState {
  const before = monthBefore(from);
  return recalculateFrom(
    {
      ...data,
      lines: data.lines.filter((l) => l.month >= from),
      assignments: data.assignments.filter((a) => a.month >= from),
    },
    from,
    LAST,
    {
      categoryMonths: stored.categoryMonths.filter((r) => r.month === before),
      planMonth: stored.planMonths.find((p) => p.month === before) ?? null,
    },
  );
}

function fromMonth(state: BudgetState, from: Month): BudgetState {
  return {
    categoryMonths: state.categoryMonths.filter((r) => r.month >= from),
    planMonths: state.planMonths.filter((p) => p.month >= from),
  };
}

/** Rebuilds over the whole fixed range, so every history has rows for the same months. */
const rebuildAll = (data: PlanData) =>
  rebuild({ ...data, lines: [...data.lines, line("chq", null, MONTHS[0] as Month, 0, true)] }, LAST);

describe("budget engine properties", () => {
  it("after a change, recalculating from the changed month equals a rebuild", async () => {
    const change = fc.oneof(
      fc.oneof(ordinaryLine, transfer).map((lines) => ({ lines, assignments: [] as EngineAssignment[] })),
      assignment.map((a) => ({ lines: [] as EngineLine[], assignments: [a] })),
    );
    await fc.assert(
      fc.property(history, change, (data, added) => {
        const changedMonths = [...added.lines.map((l) => l.month), ...added.assignments.map((a) => a.month)];
        const from = changedMonths.reduce((a, b) => (b < a ? b : a));
        const stored = rebuildAll(data);
        const changed = {
          ...data,
          lines: [...data.lines, ...added.lines],
          assignments: [...data.assignments, ...added.assignments],
        };
        expect(incremental(changed, stored, from)).toEqual(fromMonth(rebuildAll(changed), from));
      }),
    );
  });

  /** The lines added up by month and category, as D1 does it. */
  const addedUp = (lines: readonly EngineLine[]): EngineSum[] => {
    const sums = new Map<string, { sum: EngineSum; ids: Set<string> }>();
    for (const l of lines) {
      if (!budgetAccounts.includes(l.accountId) || (l.categoryId === null && l.betweenBudgetAccounts)) continue;
      const key = `${l.month}|${l.categoryId}`;
      const { sum, ids } = sums.get(key) ?? {
        sum: { categoryId: l.categoryId, month: l.month, amount: cents(0), transactions: 0 },
        ids: new Set(),
      };
      ids.add(l.transactionId);
      sums.set(key, { sum: { ...sum, amount: cents(sum.amount + l.amount), transactions: ids.size }, ids });
    }
    return [...sums.values()].map((s) => s.sum);
  };

  it("lines already added up give the same totals", async () => {
    await fc.assert(
      fc.property(history, fc.nat(40), (data, kept) => {
        const some = { ...data, lines: data.lines.slice(0, kept), sums: addedUp(data.lines.slice(kept)) };
        expect(rebuildAll(some)).toEqual(rebuildAll(data));
      }),
    );
  });

  it("recalculating only some categories gives their months, and the plan's, as a rebuild does", async () => {
    await fc.assert(
      fc.property(history, month, fc.subarray(spendingIds), (data, from, only) => {
        const stored = rebuildAll(data);
        const has = (id: string | null) => id === null || id === "income" || only.includes(id);
        const some = {
          ...data,
          categories: categories.filter((c) => has(c.id)),
          lines: data.lines.filter((l) => l.month >= from && has(l.categoryId)),
          assignments: data.assignments.filter((a) => a.month >= from && has(a.categoryId)),
        };
        const before = monthBefore(from);
        const others = stored.categoryMonths.filter((r) => r.month >= before && !has(r.categoryId));
        const state = recalculateFrom(
          some,
          from,
          LAST,
          {
            categoryMonths: stored.categoryMonths.filter((r) => r.month === before && has(r.categoryId)),
            planMonth: stored.planMonths.find((p) => p.month === before) ?? null,
          },
          [...new Set(others.map((r) => r.month))].map((m) => {
            const rows = others.filter((r) => r.month === m);
            return {
              month: m,
              assigned: cents(rows.reduce((t, r) => t + r.assigned, 0)),
              overspent: cents(rows.reduce((t, r) => t + r.overspent, 0)),
            };
          }),
        );
        const whole = fromMonth(stored, from);
        expect(state).toEqual({ ...whole, categoryMonths: whole.categoryMonths.filter((r) => has(r.categoryId)) });
      }),
    );
  });

  it("keeps the totals tied to the account balances, so nothing drifts", async () => {
    await fc.assert(
      fc.property(history, (data) => {
        const state = rebuildAll(data);
        // Cards count like any budget account: their debt is a negative balance.
        const balance = data.lines
          .filter((l) => accounts.find((a) => a.id === l.accountId)?.onBudget)
          .reduce((sum, l) => sum + l.amount, 0);
        const lastRows = state.categoryMonths.filter((r) => r.month === LAST);
        const available = lastRows.reduce((sum, r) => sum + r.available, 0);
        const last = state.planMonths.find((p) => p.month === LAST);
        // Overspending not yet taken from Waiting for a job is still in the negative Available amounts.
        expect(balance).toBe(available + (last?.uncategorisedAvailable ?? 0) + waiting(state, data, LAST));
      }),
    );
  });
});
