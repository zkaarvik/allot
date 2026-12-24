/** A small made-up YNAB plan for tests: chequing, a card and a tracking account, transfers, a split, and one scheduled transaction. */
import type { YnabPlan } from "./schema";

export function ynabTestPlan(): YnabPlan {
  const base = { hidden: false, internal: false, note: null, budgeted: 0, activity: 0, balance: 0, deleted: false };
  const account = (
    id: string,
    name: string,
    type: YnabPlan["accounts"][number]["type"],
    onBudget: boolean,
    balance: number,
  ) => ({
    id,
    name,
    type,
    on_budget: onBudget,
    closed: false,
    note: null,
    balance,
    cleared_balance: balance,
    uncleared_balance: 0,
    transfer_payee_id: `payee-to-${id}`,
    deleted: false,
  });
  const txn = (
    fields: Partial<YnabPlan["transactions"][number]> &
      Pick<YnabPlan["transactions"][number], "id" | "account_id" | "amount">,
  ) => ({
    date: "2026-11-05",
    memo: null,
    cleared: "cleared" as const,
    approved: true,
    payee_id: null,
    category_id: null,
    transfer_account_id: null,
    transfer_transaction_id: null,
    import_id: null,
    import_payee_name: null,
    import_payee_name_original: null,
    deleted: false,
    ...fields,
  });
  const categories = [
    { ...base, id: "c-rta", category_group_id: "g-internal", name: "Inflow: Ready to Assign", internal: true },
    { ...base, id: "c-uncat", category_group_id: "g-internal", name: "Uncategorized", internal: true },
    { ...base, id: "c-deferred", category_group_id: "g-internal", name: "Deferred Income SubCategory", internal: true },
    { ...base, id: "c-card", category_group_id: "g-cards", name: "Visa", internal: true },
    { ...base, id: "c-groceries", category_group_id: "g-food", name: "Groceries" },
    { ...base, id: "c-dining", category_group_id: "g-food", name: "Dining out" },
    { ...base, id: "c-old", category_group_id: "g-hidden", name: "Old category", hidden: true },
  ];
  return {
    id: "plan",
    name: "Made-up plan",
    first_month: "2026-11-01",
    last_month: "2026-12-01",
    currency_format: { iso_code: "CAD", decimal_digits: 2 },
    accounts: [
      account("a-chq", "Chequing", "checking", true, 1_890_000),
      account("a-visa", "Visa", "creditCard", true, -40_000),
      account("a-inv", "Investments", "otherAsset", false, 210_000),
    ],
    payees: [
      { id: "p-market", name: "Corner market", transfer_account_id: null, deleted: false },
      { id: "p-market-2", name: "Corner market", transfer_account_id: null, deleted: false },
      { id: "p-work", name: "Employer", transfer_account_id: null, deleted: false },
      { id: "payee-to-a-visa", name: "Transfer : Visa", transfer_account_id: "a-visa", deleted: false },
    ],
    category_groups: [
      { id: "g-internal", name: "Internal Master Category", hidden: false, internal: true, deleted: false },
      { id: "g-cards", name: "Credit Card Payments", hidden: false, internal: true, deleted: false },
      { id: "g-food", name: "Food", hidden: false, internal: false, deleted: false },
      { id: "g-hidden", name: "Hidden Categories", hidden: false, internal: true, deleted: false },
    ],
    categories,
    months: [
      {
        month: "2026-11-01",
        note: "First month in Allot",
        income: 2_000_000,
        budgeted: 500_000,
        activity: -110_000,
        to_be_budgeted: 1_500_000,
        deleted: false,
        categories: categories.map((c) =>
          c.id === "c-groceries" ? { ...c, budgeted: 500_000, activity: -70_000, balance: 430_000 } : c,
        ),
      },
    ],
    transactions: [
      txn({ id: "t-pay", account_id: "a-chq", amount: 2_000_000, payee_id: "p-work", category_id: "c-rta" }),
      txn({
        id: "t-shop",
        account_id: "a-chq",
        amount: -30_000,
        payee_id: "p-market-2",
        category_id: "c-groceries",
        import_payee_name_original: "CORNER MKT #12",
      }),
      txn({
        id: "t-card",
        account_id: "a-visa",
        amount: -40_000,
        payee_id: "p-market",
        category_id: "split-marker",
        approved: false,
      }),
      // Paying the card: a transfer between budget accounts, no category.
      txn({
        id: "t-pay-card-out",
        account_id: "a-chq",
        amount: -50_000,
        payee_id: "payee-to-a-visa",
        transfer_account_id: "a-visa",
        transfer_transaction_id: "t-pay-card-in",
      }),
      txn({
        id: "t-pay-card-in",
        account_id: "a-visa",
        amount: 50_000,
        transfer_account_id: "a-chq",
        transfer_transaction_id: "t-pay-card-out",
      }),
      // Into a tracking account, the budget side split across categories.
      txn({
        id: "t-invest-out",
        account_id: "a-chq",
        amount: -40_000,
        transfer_account_id: "a-inv",
        transfer_transaction_id: "t-invest-in",
        category_id: "split-marker",
      }),
      txn({
        id: "t-invest-in",
        account_id: "a-inv",
        amount: 40_000,
        transfer_account_id: "a-chq",
        transfer_transaction_id: "t-invest-out",
      }),
      // A tracking account transaction with a category YNAB ignores.
      txn({ id: "t-growth", account_id: "a-inv", amount: 170_000, category_id: "c-dining" }),
      txn({ id: "t-uncat", account_id: "a-chq", amount: -10_000, category_id: "c-uncat", date: "2026-12-02" }),
    ],
    subtransactions: [
      {
        id: "s-1",
        transaction_id: "t-card",
        amount: -25_000,
        memo: "Food",
        payee_id: null,
        category_id: "c-groceries",
        transfer_account_id: null,
        deleted: false,
      },
      {
        id: "s-2",
        transaction_id: "t-card",
        amount: -15_000,
        memo: null,
        payee_id: "p-work",
        category_id: "c-dining",
        transfer_account_id: null,
        deleted: false,
      },
      {
        id: "s-3",
        transaction_id: "t-invest-out",
        amount: -15_000,
        memo: null,
        payee_id: null,
        category_id: "c-groceries",
        transfer_account_id: null,
        deleted: false,
      },
      {
        id: "s-4",
        transaction_id: "t-invest-out",
        amount: -25_000,
        memo: null,
        payee_id: null,
        category_id: "c-dining",
        transfer_account_id: null,
        deleted: false,
      },
    ],
    scheduled_transactions: [
      {
        id: "sched",
        date_first: "2026-01-01",
        date_next: "2027-01-01",
        frequency: "monthly",
        amount: -20_000,
        memo: null,
        account_id: "a-chq",
        payee_id: "p-market",
        category_id: "c-groceries",
        transfer_account_id: null,
        deleted: false,
      },
    ],
    scheduled_subtransactions: [],
  };
}
