import { describe, expect, it } from "vitest";
import { parseYnabExport } from "./schema";

/** A small made-up export with one of each row, shaped like YNAB's, including fields the import ignores. */
function madeUpExport() {
  const category = {
    id: "cat-groceries",
    category_group_id: "group-food",
    name: "Groceries",
    hidden: false,
    internal: false,
    note: null,
    budgeted: 400_000,
    activity: -123_450,
    balance: 276_550,
    goal_type: null,
    deleted: false,
  };
  return {
    data: {
      server_knowledge: 42,
      plan: {
        id: "plan-1",
        name: "Made-up plan",
        last_modified_on: "2026-12-14T10:00:00Z",
        first_month: "2026-11-01",
        last_month: "2026-12-01",
        date_format: { format: "YYYY-MM-DD" },
        currency_format: { iso_code: "CAD", decimal_digits: 2, currency_symbol: "$" },
        accounts: [
          {
            id: "acct-chequing",
            name: "Chequing",
            type: "checking",
            on_budget: true,
            closed: false,
            note: null,
            balance: 1_000_000,
            balance_formatted: "$1,000.00",
            cleared_balance: 1_000_000,
            uncleared_balance: 0,
            transfer_payee_id: "payee-transfer-chequing",
            direct_import_linked: false,
            deleted: false,
          },
        ],
        payees: [
          { id: "payee-market", name: "Corner market", transfer_account_id: null, deleted: false, hidden: false },
        ],
        payee_locations: [],
        category_groups: [{ id: "group-food", name: "Food", hidden: false, internal: false, deleted: false }],
        categories: [category],
        months: [
          {
            month: "2026-12-01",
            note: null,
            income: 0,
            budgeted: 400_000,
            activity: -123_450,
            to_be_budgeted: 0,
            age_of_money: 30,
            deleted: false,
            categories: [category],
          },
        ],
        transactions: [
          {
            id: "txn-1",
            date: "2026-12-03",
            amount: -123_450,
            memo: null,
            cleared: "cleared",
            approved: true,
            flag_color: null,
            account_id: "acct-chequing",
            payee_id: "payee-market",
            category_id: "split-marker",
            transfer_account_id: null,
            transfer_transaction_id: null,
            matched_transaction_id: null,
            import_id: null,
            import_payee_name: null,
            import_payee_name_original: null,
            debt_transaction_type: null,
            deleted: false,
          },
        ],
        subtransactions: [
          {
            id: "sub-1",
            transaction_id: "txn-1",
            amount: -123_450,
            memo: "Weekly shop",
            payee_id: null,
            category_id: "cat-groceries",
            transfer_account_id: null,
            deleted: false,
          },
        ],
        scheduled_transactions: [
          {
            id: "sched-1",
            date_first: "2026-01-15",
            date_next: "2027-01-15",
            frequency: "monthly",
            amount: -50_000,
            memo: null,
            account_id: "acct-chequing",
            payee_id: "payee-market",
            category_id: "cat-groceries",
            transfer_account_id: null,
            deleted: false,
            subtransactions: [],
          },
        ],
        scheduled_subtransactions: [],
      },
    },
  };
}

describe("parseYnabExport", () => {
  it("reads a well-formed export and drops fields the import doesn't use", () => {
    const result = parseYnabExport(JSON.stringify(madeUpExport()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.serverKnowledge).toBe(42);
    expect(result.plan.transactions[0]).not.toHaveProperty("flag_color");
    expect(result.plan.months[0]?.categories[0]).not.toHaveProperty("goal_type");
    expect(result.plan.months[0]?.categories[0]?.balance).toBe(276_550);
  });

  it("says so when the file isn't JSON", () => {
    const result = parseYnabExport("not json");
    expect(result).toEqual({ ok: false, problems: [expect.stringContaining("isn't JSON")] });
  });

  it("names the field when something doesn't fit", () => {
    const file = madeUpExport();
    const plan = file.data.plan;
    plan.accounts[0]!.type = "crypto";
    plan.transactions[0]!.date = "03/12/2026";
    plan.transactions[0]!.amount = -123.45;
    plan.transactions[0]!.cleared = "maybe";
    const result = parseYnabExport(JSON.stringify(file));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toEqual([
      expect.stringMatching(/^accounts\.0\.type: /),
      expect.stringMatching(/^transactions\.0\.date: Expected a date/),
      expect.stringMatching(/^transactions\.0\.amount: /),
      expect.stringMatching(/^transactions\.0\.cleared: /),
    ]);
  });

  it("lists at most 20 problems and counts the rest", () => {
    const file = madeUpExport();
    const transaction = file.data.plan.transactions[0]!;
    file.data.plan.transactions = Array.from({ length: 25 }, (_, i) => ({ ...transaction, id: `t${i}`, date: "bad" }));
    const result = parseYnabExport(JSON.stringify(file));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toHaveLength(21);
    expect(result.problems.at(-1)).toBe("And 5 more.");
  });
});
