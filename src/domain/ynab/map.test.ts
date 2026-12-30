import { describe, expect, it } from "vitest";
import { IMPORT_LIMITS, NOTES_MAX } from "../limits";
import { importId, timeOfDate } from "./ids";
import { type ImportIssue, mapYnabPlan, type MappedPlan } from "./map";
import type { YnabPlan } from "./schema";
import { ynabTestPlan } from "./testPlan";

/** A made-up plan: chequing, a card, an investment (tracking), and YNAB's own groups. */
const plan = ynabTestPlan;

const PLAN_ID = "01JDEVPLANTEST000000000000";
const id = (kind: string, key: string, time?: number) => importId(PLAN_ID, kind, key, time);

function mapped(ynab = plan()): { plan: MappedPlan; warnings: ImportIssue[] } {
  const result = mapYnabPlan(ynab, { planId: PLAN_ID, currency: "CAD" });
  if (!result.ok) throw new Error(`Expected no errors: ${result.errors.map((e) => e.code).join(", ")}`);
  return result;
}

/** Whether a row was made from the YNAB transaction: its ID is worked out from YNAB's and the date. */
const isYnab = (t: { id: string; date: string }, ynabId: string) =>
  t.id === id("transaction", ynabId, timeOfDate(t.date));

function errorCodes(ynab: YnabPlan): string[] {
  const result = mapYnabPlan(ynab, { planId: PLAN_ID, currency: "CAD" });
  return result.ok ? [] : result.errors.map((e) => e.code);
}

describe("mapYnabPlan", () => {
  it("maps accounts with suggested kinds, or the kinds chosen", () => {
    expect(mapped().plan.accounts.map((a) => [a.name, a.kind, a.onBudget, a.sort])).toEqual([
      ["Chequing", "chequing", true, 0],
      ["Visa", "credit_card", true, 1],
      ["Investments", "other_asset", false, 0],
    ]);
    const chosen = mapYnabPlan(plan(), { planId: PLAN_ID, currency: "CAD", kinds: { "a-inv": "investment" } });
    expect(chosen.ok && chosen.plan.accounts[2]?.kind).toBe("investment");
  });

  it("turns YNAB's own groups into Allot's: income and a hidden group, leaving out card payments", () => {
    const { groups, categories } = mapped().plan;
    expect(groups.map((g) => [g.name, g.system, g.hidden])).toEqual([
      ["Food", null, false],
      ["Hidden categories", null, true],
      ["Income", "income", false],
    ]);
    expect(categories.map((c) => c.name)).not.toContain("Visa");
    expect(categories.find((c) => c.role === "income")).toMatchObject({ name: "Income", ynabId: "c-rta" });
    expect(categories.find((c) => c.name === "Old category")?.hidden).toBe(true);
    expect(categories.map((c) => c.name)).not.toContain("Uncategorized");
  });

  it("combines payees with the same name and leaves out YNAB's transfer payees", () => {
    const { plan: p, warnings } = mapped();
    expect(p.payees.map((x) => x.name)).toEqual(["Corner market", "Employer"]);
    const shop = p.transactions.find((t) => isYnab(t, "t-shop"));
    expect(shop?.payeeId).toBe(id("payee", "p-market"));
    expect(shop?.payeeRaw).toBe("CORNER MKT #12");
    expect(warnings.find((w) => w.code === "payees_merged")?.count).toBe(1);
  });

  it("maps income, splits, transfers and uncategorized lines", () => {
    const { plan: p } = mapped();
    const linesOf = (ynabId: string) => {
      const t = p.transactions.find((x) => isYnab(x, ynabId))!;
      return p.lines.filter((l) => l.transactionId === t.id).map((l) => [l.categoryId, l.amount]);
    };
    expect(linesOf("t-pay")).toEqual([[id("category", "income"), 200_000]]);
    expect(linesOf("t-card")).toEqual([
      [id("category", "c-groceries"), -2_500],
      [id("category", "c-dining"), -1_500],
    ]);
    expect(linesOf("t-pay-card-out")).toEqual([[null, -5_000]]);
    expect(linesOf("t-invest-out")).toEqual([
      [id("category", "c-groceries"), -1_500],
      [id("category", "c-dining"), -2_500],
    ]);
    expect(linesOf("t-invest-in")).toEqual([[null, 4_000]]);
    expect(linesOf("t-uncat")).toEqual([[null, -1_000]]);

    const out = p.transactions.find((t) => isYnab(t, "t-pay-card-out"))!;
    const into = p.transactions.find((t) => isYnab(t, "t-pay-card-in"))!;
    expect(out.transferTransactionId).toBe(into.id);
    expect(into.transferTransactionId).toBe(out.id);
    expect(out.payeeId).toBeNull();
    expect(p.counts).toMatchObject({ transactions: 9, transfers: 4, splits: 2, lines: 11, toApprove: 1 });
  });

  it("drops categories in tracking accounts, as YNAB leaves them out of the plan", () => {
    const { plan: p, warnings } = mapped();
    const growth = p.transactions.find((t) => isYnab(t, "t-growth"))!;
    expect(p.lines.find((l) => l.transactionId === growth.id)?.categoryId).toBeNull();
    expect(warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["tracking_category", "to_approve", "uncategorised", "split_line_payees"]),
    );
  });

  it("says when a transfer to a tracking account has no category, but not one between budget accounts", () => {
    const p = plan();
    p.transactions = p.transactions.filter((t) => t.id !== "t-uncat");
    const codes = () => mapped(p).warnings.map((w) => w.code);
    expect(codes()).not.toContain("uncategorised");
    p.transactions.find((t) => t.id === "t-invest-out")!.category_id = null;
    p.subtransactions = p.subtransactions.filter((l) => l.transaction_id !== "t-invest-out");
    expect(codes()).toContain("uncategorised");
  });

  it("says that targets aren't imported, leaving out hidden categories", () => {
    const p = plan();
    expect(mapped(p).warnings.map((w) => w.code)).not.toContain("targets");
    for (const c of p.categories) if (["c-groceries", "c-dining", "c-old"].includes(c.id)) c.goal_type = "NEED";
    expect(mapped(p).warnings.find((w) => w.code === "targets")).toMatchObject({
      count: 2,
      examples: ["Groceries", "Dining out"],
    });
  });

  it("brings across assignments, month notes, scheduled transactions and YNAB's figures in cents", () => {
    const { plan: p } = mapped();
    expect(p.assignments).toEqual([{ month: "2026-11", categoryId: id("category", "c-groceries"), amount: 50_000 }]);
    expect(p.monthNotes).toEqual([{ month: "2026-11", notes: "First month in Allot" }]);
    expect(p.scheduled[0]).toMatchObject({
      firstDate: "2026-01-01",
      nextDate: "2027-01-01",
      frequency: "monthly",
      amount: -2_000,
      lines: [{ id: id("scheduled-line", "sched#0"), categoryId: id("category", "c-groceries"), amount: -2_000 }],
    });
    expect(p.ynab.months).toEqual([
      { month: "2026-11", income: 200_000, assigned: 50_000, activity: -11_000, toBeBudgeted: 150_000 },
    ]);
    expect(p.ynab.accounts[0]).toEqual({ accountId: id("account", "a-chq"), balance: 189_000, cleared: 189_000 });
    expect(p.ynab.categoryMonths.find((c) => c.categoryId === id("category", "c-groceries"))).toEqual({
      month: "2026-11",
      categoryId: id("category", "c-groceries"),
      assigned: 50_000,
      activity: -7_000,
      available: 43_000,
    });
    expect(p.ynab.uncategorisedMonths).toEqual([{ month: "2026-11", activity: 0, available: 0 }]);
  });

  it("leaves out money assigned to card payment categories, and lines in them come in needing a category", () => {
    const p = plan();
    const month = p.months[0]!;
    month.categories = month.categories.map((c) =>
      c.id === "c-card" ? { ...c, budgeted: 20_000, balance: 60_000 } : c,
    );
    const shop = p.transactions.find((t) => t.id === "t-shop")!;
    p.transactions.push({
      ...shop,
      id: "t-refund",
      account_id: "a-visa",
      amount: 5_000,
      category_id: "c-card",
      import_payee_name_original: null,
    });
    const result = mapped(p);
    expect(result.plan.assignments.map((a) => a.categoryId)).not.toContain(id("category", "c-card"));
    expect(result.plan.ynab.paymentCategoryMonths).toEqual([
      { month: "2026-11", name: "Visa", assigned: 2_000, activity: 0, available: 6_000 },
    ]);
    const refund = result.plan.transactions.find((t) => isYnab(t, "t-refund"))!;
    expect(result.plan.lines.find((l) => l.transactionId === refund.id)?.categoryId).toBeNull();
    expect(result.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["payment_assigned", "payment_category_line"]),
    );
  });

  it("gives the same IDs every time, different ones in another plan, and transaction IDs that sort by date", () => {
    const first = mapped().plan;
    expect(mapped().plan.lines.map((l) => l.id)).toEqual(first.lines.map((l) => l.id));
    const other = mapYnabPlan(plan(), { planId: "01JDEVPLANOTHER00000000000", currency: "CAD" });
    expect(other.ok && other.plan.transactions[0]?.id).not.toBe(first.transactions[0]?.id);
    const uncat = first.transactions.find((t) => isYnab(t, "t-uncat"))!;
    expect(first.transactions.every((t) => t === uncat || t.id < uncat.id)).toBe(true);
    expect(uncat.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  describe("errors", () => {
    it("refuses amounts with fractions of a cent", () => {
      const p = plan();
      p.transactions[1]!.amount = -30_005;
      expect(errorCodes(p)).toContain("amount_not_cents");
    });

    it("refuses a transfer whose other side doesn't point back", () => {
      const p = plan();
      p.transactions[4]!.transfer_transaction_id = "t-pay";
      expect(errorCodes(p)).toContain("transfer_unpaired");
    });

    it("refuses a split transfer between budget accounts", () => {
      const p = plan();
      p.subtransactions.push({
        ...p.subtransactions[2]!,
        id: "s-5",
        transaction_id: "t-pay-card-out",
        amount: -50_000,
      });
      expect(errorCodes(p)).toContain("split_transfer");
    });

    it("refuses splits that don't add up", () => {
      const p = plan();
      p.subtransactions[0]!.amount = -24_000;
      expect(errorCodes(p)).toContain("split_total");
    });

    it("refuses lines in YNAB's Deferred Income category and in categories not in the file", () => {
      const p = plan();
      p.transactions[0]!.category_id = "c-deferred";
      p.transactions[1]!.category_id = "c-missing";
      expect(errorCodes(p)).toEqual(expect.arrayContaining(["internal_category", "unknown_category"]));
    });

    describe("what the Worker would refuse once the plan has been cleared", () => {
      const long = (n: number) => "x".repeat(n);
      /** The shop's transaction as a split of `n` lines of $1.00. */
      const split = (n: number) => {
        const p = plan();
        p.transactions[1]!.amount = -1_000 * n;
        for (let i = 0; i < n; i++)
          p.subtransactions.push({ ...p.subtransactions[0]!, id: `n-${i}`, transaction_id: "t-shop", amount: -1_000 });
        return p;
      };

      it("takes each field at its limit", () => {
        const p = split(IMPORT_LIMITS.lines);
        p.payees[0]!.name = long(IMPORT_LIMITS.name);
        p.transactions[0]!.memo = long(IMPORT_LIMITS.memo);
        p.months[0]!.note = long(NOTES_MAX);
        expect(errorCodes(p)).toEqual([]);
      });

      it("refuses splits with too many lines", () => {
        expect(errorCodes(split(IMPORT_LIMITS.lines + 1))).toEqual(["split_lines"]);
      });

      it("refuses blank names, saying where they are", () => {
        const p = plan();
        p.categories.find((c) => c.id === "c-dining")!.name = "  ";
        const result = mapYnabPlan(p, { planId: PLAN_ID, currency: "CAD" });
        expect(!result.ok && result.errors).toMatchObject([{ code: "name_blank", examples: ["A category in Food"] }]);
      });

      it.each<[string, string, (p: YnabPlan) => void]>([
        ["an account's name", "name_long", (p) => (p.accounts[0]!.name = long(IMPORT_LIMITS.name + 1))],
        ["a payee's name", "name_long", (p) => (p.payees[0]!.name = long(IMPORT_LIMITS.name + 1))],
        ["the plan's name", "name_long", (p) => (p.name = long(IMPORT_LIMITS.name + 1))],
        ["a memo", "memo_long", (p) => (p.transactions[0]!.memo = long(IMPORT_LIMITS.memo + 1))],
        ["a split line's memo", "memo_long", (p) => (p.subtransactions[0]!.memo = long(IMPORT_LIMITS.memo + 1))],
        [
          "a scheduled transaction's memo",
          "memo_long",
          (p) => (p.scheduled_transactions[0]!.memo = long(IMPORT_LIMITS.memo + 1)),
        ],
        ["a month's note", "note_long", (p) => (p.months[0]!.note = long(NOTES_MAX + 1))],
        [
          "a schedule starting after its next date",
          "scheduled_dates",
          (p) => (p.scheduled_transactions[0]!.date_first = "2027-02-01"),
        ],
        [
          "a scheduled transfer to its own account",
          "scheduled_transfer",
          (p) => (p.scheduled_transactions[0]!.transfer_account_id = "a-chq"),
        ],
      ])("refuses %s", (_what, code, change) => {
        const p = plan();
        change(p);
        expect(errorCodes(p)).toEqual([code]);
      });

      it("refuses scheduled splits that don't add up", () => {
        const p = plan();
        p.scheduled_subtransactions.push({
          id: "x",
          scheduled_transaction_id: "sched",
          amount: -5_000,
          memo: null,
          payee_id: null,
          category_id: "c-groceries",
          transfer_account_id: null,
          deleted: false,
        });
        expect(errorCodes(p)).toEqual(["split_total"]);
      });

      it("cuts the bank's own text, which can't be changed in YNAB", () => {
        const p = plan();
        p.transactions[1]!.import_payee_name_original = long(IMPORT_LIMITS.payeeRaw + 1);
        expect(mapped(p).plan.transactions.find((t) => isYnab(t, "t-shop"))?.payeeRaw).toBe(
          long(IMPORT_LIMITS.payeeRaw),
        );
      });
    });

    it("refuses a plan in another currency", () => {
      const p = plan();
      p.currency_format.iso_code = "USD";
      expect(errorCodes(p)).toEqual(["currency"]);
      const result = mapYnabPlan(p, { planId: PLAN_ID, currency: "CAD" });
      expect(!result.ok && result.errors[0]?.message).toBe(
        "This YNAB plan is in U.S. dollars, and this Allot plan is in Canadian dollars. Import it into a plan in U.S. dollars.",
      );
    });

    it("maps a plan in the Allot plan's own currency, in its minor unit", () => {
      const usd = plan();
      usd.currency_format = { iso_code: "USD", decimal_digits: 2 };
      const dollars = mapYnabPlan(usd, { planId: PLAN_ID, currency: "USD" });
      const cad = mapYnabPlan(plan(), { planId: PLAN_ID, currency: "CAD" });
      expect(dollars.ok && cad.ok && dollars.plan.transactions).toEqual(cad.ok && cad.plan.transactions);

      const jpy = plan();
      jpy.currency_format = { iso_code: "JPY", decimal_digits: 0 };
      const yen = mapYnabPlan(jpy, { planId: PLAN_ID, currency: "JPY" });
      if (!yen.ok || !cad.ok) throw new Error("Expected both to map");
      // Milliunits ÷ 1000: YNAB's 2,000,000 is ¥2,000, where it's $2,000.00 (200,000 cents) in CAD.
      expect(yen.plan.transactions.map((t) => t.amount)).toEqual(cad.plan.transactions.map((t) => t.amount / 100));
      expect(yen.plan.ynab.accounts.map((a) => a.balance)).toEqual(cad.plan.ynab.accounts.map((a) => a.balance / 100));

      jpy.transactions[1]!.amount = -30_500;
      const fraction = mapYnabPlan(jpy, { planId: PLAN_ID, currency: "JPY" });
      expect(!fraction.ok && fraction.errors.find((e) => e.code === "amount_not_cents")?.message).toBe(
        "Some amounts have fractions of the smallest unit of Japanese yen, so they can't be imported exactly. Change them in YNAB.",
      );
    });
  });
});
