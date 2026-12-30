/**
 * Turns a parsed YNAB plan into Allot rows (technical design §10.3), with counts and warnings for the
 * preview and YNAB's own figures for the verification report (§10.5). Pure: the browser runs it
 * before anything is sent.
 *
 * Every row gets a stable ID from its YNAB ID (`ids.ts`), and references use those IDs, so the upload
 * can send rows in any batches. Rows carry the columns of their tables in `src/db/schema.ts`, less
 * `planId` and the timestamps, which the Worker adds.
 *
 * Problems that would make the numbers wrong, or that the Worker would refuse part way through, are
 * errors: nothing is imported until there are none. Other rows left out or changed are warnings.
 */
import { currencyName } from "../currency";
import { type Cents, type CurrencyCode, cents, formatMoney, minorUnits } from "../money";
import { IMPORT_LIMITS, NOTES_MAX } from "../limits";
import { type Month, monthOf } from "../months";
import { importId, timeOfDate } from "./ids";
import type { YnabAccount, YnabFrequency, YnabPlan, YnabTransaction } from "./schema";

// ——— Allot rows ———

/** Mirrors `accountKinds` in `src/db/schema.ts`. */
export type AllotAccountKind =
  | "chequing"
  | "savings"
  | "cash"
  | "credit_card"
  | "line_of_credit"
  | "investment"
  | "mortgage"
  | "loan"
  | "other_asset"
  | "other_liability";

export interface ImportAccount {
  id: string;
  ynabId: string;
  name: string;
  kind: AllotAccountKind;
  onBudget: boolean;
  closed: boolean;
  sort: number;
}

export interface ImportGroup {
  id: string;
  name: string;
  sort: number;
  hidden: boolean;
  system: "income" | null;
}

export interface ImportCategory {
  id: string;
  /** Null for Allot's income category, which stands in for YNAB's "Inflow: Ready to Assign". */
  ynabId: string | null;
  groupId: string;
  name: string;
  role: "spending" | "income";
  sort: number;
  hidden: boolean;
}

export interface ImportPayee {
  id: string;
  ynabId: string;
  name: string;
}

export interface ImportTransaction {
  id: string;
  accountId: string;
  date: string;
  amount: Cents;
  payeeId: string | null;
  payeeRaw: string | null;
  memo: string | null;
  cleared: "uncleared" | "cleared" | "reconciled";
  needsReview: boolean;
  transferTransactionId: string | null;
  source: "ynab";
}

export interface ImportLine {
  id: string;
  transactionId: string;
  categoryId: string | null;
  amount: Cents;
  memo: string | null;
  month: Month;
}

export interface ImportScheduled {
  id: string;
  ynabId: string;
  accountId: string;
  /** The other account, for a scheduled transfer. */
  transferAccountId: string | null;
  firstDate: string;
  nextDate: string;
  frequency: YnabFrequency;
  amount: Cents;
  payeeId: string | null;
  memo: string | null;
  lines: { id: string; categoryId: string | null; amount: Cents; memo: string | null }[];
}

export interface ImportAssignment {
  month: Month;
  categoryId: string;
  amount: Cents;
}

export interface ImportMonthNote {
  month: Month;
  notes: string;
}

/** YNAB's own figures, for the verification report. */
export interface YnabFigures {
  accounts: { accountId: string; balance: Cents; cleared: Cents }[];
  /** Every month YNAB lists each category in, for spending categories. */
  categoryMonths: { month: Month; categoryId: string; assigned: Cents; activity: Cents; available: Cents }[];
  /**
   * YNAB's card payment categories, which aren't imported: their surplus beyond the cards' debt is in
   * Allot's "Waiting for a job" (technical design §10.5). Named by YNAB's category name, the card's name.
   */
  paymentCategoryMonths: { month: Month; name: string; assigned: Cents; activity: Cents; available: Cents }[];
  /** YNAB's own "Uncategorized" category each month, Allot's "Needs a category". */
  uncategorisedMonths: { month: Month; activity: Cents; available: Cents }[];
  /** YNAB's month totals. `toBeBudgeted` is "Ready to Assign", Allot's "Waiting for a job". */
  months: { month: Month; income: Cents; assigned: Cents; activity: Cents; toBeBudgeted: Cents }[];
}

export interface ImportCounts {
  budgetAccounts: number;
  trackingAccounts: number;
  closedAccounts: number;
  groups: number;
  categories: number;
  hiddenCategories: number;
  payees: number;
  transactions: number;
  transfers: number;
  splits: number;
  lines: number;
  toApprove: number;
  months: number;
  firstMonth: Month | null;
  lastMonth: Month | null;
  assignments: number;
  scheduled: number;
  monthNotes: number;
}

export interface ImportIssue {
  code: string;
  message: string;
  count: number;
  /** A few of the rows involved: a date and amount, or a name. */
  examples: string[];
}

export interface MappedPlan {
  accounts: ImportAccount[];
  groups: ImportGroup[];
  categories: ImportCategory[];
  payees: ImportPayee[];
  transactions: ImportTransaction[];
  lines: ImportLine[];
  scheduled: ImportScheduled[];
  assignments: ImportAssignment[];
  monthNotes: ImportMonthNote[];
  ynab: YnabFigures;
  counts: ImportCounts;
}

export type MapResult =
  | { ok: true; plan: MappedPlan; warnings: ImportIssue[] }
  | { ok: false; errors: ImportIssue[]; warnings: ImportIssue[] };

export interface MapOptions {
  /** The Allot plan the rows go into. It's part of every ID, so two plans never share one. */
  planId: string;
  /** Account kinds the person chose in the preview, by YNAB account ID. Others use `suggestedKind`. */
  kinds?: Readonly<Record<string, AllotAccountKind>>;
  /** The Allot plan's currency (ISO 4217). The YNAB plan must be in the same one; Allot never converts. */
  currency: CurrencyCode;
}

// ——— YNAB's own groups and categories ———

const INTERNAL_GROUP = "Internal Master Category";
const CARD_PAYMENTS_GROUP = "Credit Card Payments";
const HIDDEN_GROUP = "Hidden Categories";
const READY_TO_ASSIGN = "Inflow: Ready to Assign";
const UNCATEGORISED = "Uncategorized";

const EXAMPLES = 5;

/** The Allot kind for a YNAB account type. Debts that YNAB keeps on budget aren't supported yet. */
export function suggestedKind(account: Pick<YnabAccount, "type" | "on_budget">): AllotAccountKind {
  switch (account.type) {
    case "checking":
      return "chequing";
    case "savings":
      return "savings";
    case "cash":
      return "cash";
    case "creditCard":
      return "credit_card";
    // On budget, YNAB treats a line of credit like a card, with a payment category.
    case "lineOfCredit":
      return account.on_budget ? "credit_card" : "line_of_credit";
    case "otherAsset":
      return "other_asset";
    case "otherLiability":
      return "other_liability";
    case "mortgage":
      return "mortgage";
    case "autoLoan":
    case "studentLoan":
    case "personalLoan":
    case "medicalDebt":
    case "otherDebt":
      return "loan";
  }
}

/**
 * Whether YNAB's type leaves the Allot one unclear, so the import asks: YNAB has one type for every
 * asset and for every other debt, and treats a line of credit on budget like a card. Loans on budget
 * have to change before they can come across. A closed account's type hardly matters.
 */
export function kindIsUnsure(account: Pick<YnabAccount, "type" | "on_budget" | "closed">): boolean {
  if (account.on_budget && ["mortgage", "loan"].includes(suggestedKind(account))) return true;
  if (account.closed) return false;
  return (
    account.type === "otherAsset" ||
    account.type === "otherLiability" ||
    (account.type === "lineOfCredit" && account.on_budget)
  );
}

class Issues {
  private byCode = new Map<string, ImportIssue>();

  add(code: string, message: string, example?: string) {
    let issue = this.byCode.get(code);
    if (!issue) this.byCode.set(code, (issue = { code, message, count: 0, examples: [] }));
    issue.count++;
    if (example !== undefined && issue.examples.length < EXAMPLES) issue.examples.push(example);
  }

  get size() {
    return this.byCode.size;
  }

  list(): ImportIssue[] {
    return [...this.byCode.values()];
  }
}

/**
 * Milliunits (YNAB's thousandths) to the currency's minor unit: ÷10 for cents, ÷1000 for yen, as they
 * are for BHD's thousandths. A remainder can't be imported exactly, so it's an error.
 */
function amountReader(currency: CurrencyCode, errors: Issues) {
  const digits = minorUnits(currency);
  const divisor = 10 ** Math.max(0, 3 - digits);
  const multiplier = 10 ** Math.max(0, digits - 3);
  const smallest = digits === 2 ? "a cent" : `the smallest unit of ${currencyName(currency)}`;
  return {
    toCents: (milliunits: number, example: string): Cents => {
      if (milliunits % divisor !== 0) {
        errors.add(
          "amount_not_cents",
          `Some amounts have fractions of ${smallest}, so they can't be imported exactly. Change them in YNAB.`,
          example,
        );
        return cents(Math.round(milliunits / divisor) * multiplier);
      }
      return cents((milliunits / divisor) * multiplier);
    },
    /** For examples in the preview: "2026-12-01, −$84.17 in Scotiabank Visa". Rounded if it isn't exact. */
    format: (milliunits: number) => formatMoney(cents(Math.round(milliunits / divisor) * multiplier), currency),
  };
}

const ynabMonth = (month: string): Month => month.slice(0, 7);

export function mapYnabPlan(ynab: YnabPlan, options: MapOptions): MapResult {
  const { planId } = options;
  const errors = new Issues();
  const warnings = new Issues();
  const id = (kind: string, key: string, time?: number) => importId(planId, kind, key, time);
  const reader = amountReader(options.currency, errors);
  const toCents = reader.toCents;
  const formatAmount = reader.format;
  const describe = (t: Pick<YnabTransaction, "date" | "amount">, accountName: string | undefined) =>
    `${t.date}, ${formatAmount(t.amount)}${accountName ? ` in ${accountName}` : ""}`;

  const ynabCurrency = ynab.currency_format.iso_code.toUpperCase();
  if (ynabCurrency !== options.currency) {
    errors.add(
      "currency",
      `This YNAB plan is in ${currencyName(ynabCurrency)}, and this Allot plan is in ${currencyName(options.currency)}. Import it into a plan in ${currencyName(ynabCurrency)}.`,
    );
  }

  // The Worker refuses these too, but only once the plan has been cleared (`importYnab.ts`).
  const checkName = (name: string, what: string): string => {
    const trimmed = name.trim();
    if (!trimmed) errors.add("name_blank", "Some things have no name in YNAB. Give each one a name there.", what);
    if (trimmed.length > IMPORT_LIMITS.name) {
      errors.add(
        "name_long",
        `Some names are longer than ${IMPORT_LIMITS.name} characters. Shorten them in YNAB.`,
        `${what}, ${trimmed.slice(0, 40)}…`,
      );
    }
    return trimmed;
  };
  const memoText = (memo: string | null, example: string): string | null => {
    const trimmed = memo?.trim() || null;
    if (trimmed && trimmed.length > IMPORT_LIMITS.memo) {
      errors.add(
        "memo_long",
        `Some memos are longer than ${IMPORT_LIMITS.memo} characters. Shorten them in YNAB.`,
        example,
      );
    }
    return trimmed;
  };
  const checkLineCount = (lines: number, example: string) => {
    if (lines > IMPORT_LIMITS.lines) {
      errors.add(
        "split_lines",
        `Some splits have more than ${IMPORT_LIMITS.lines} lines, the most Allot can keep. Divide them into smaller transactions in YNAB.`,
        example,
      );
    }
  };
  checkName(ynab.name, "The plan");

  const live = <T extends { deleted: boolean }>(rows: T[], what: string): T[] => {
    const kept = rows.filter((r) => !r.deleted);
    for (let i = kept.length; i < rows.length; i++)
      warnings.add(`deleted_${what}`, `Deleted ${what} in the file are left out.`);
    return kept;
  };

  // ——— Accounts ———
  const ynabAccounts = live(ynab.accounts, "accounts");
  const accounts: ImportAccount[] = [];
  const accountById = new Map<string, ImportAccount>();
  const budgetSort = { budget: 0, tracking: 0 };
  for (const a of ynabAccounts) {
    const kind = options.kinds?.[a.id] ?? suggestedKind(a);
    if (a.on_budget && ["mortgage", "loan"].includes(kind)) {
      errors.add(
        "budget_debt",
        "Allot can't import loans and mortgages that are budget accounts in YNAB. Choose another type for these accounts.",
        a.name,
      );
    }
    if (kind === "credit_card" && !a.on_budget) {
      errors.add(
        "card_tracking",
        "A credit card must be a budget account in Allot. Choose another type for these tracking accounts.",
        a.name,
      );
    }
    const account: ImportAccount = {
      id: id("account", a.id),
      ynabId: a.id,
      name: checkName(a.name, "An account"),
      kind,
      onBudget: a.on_budget,
      closed: a.closed,
      sort: a.on_budget ? budgetSort.budget++ : budgetSort.tracking++,
    };
    accounts.push(account);
    accountById.set(a.id, account);
    if (a.note) warnings.add("account_notes", "Account notes aren't kept: Allot accounts don't have notes.", a.name);
  }
  const accountName = (ynabId: string) => accountById.get(ynabId)?.name;

  // ——— Groups and categories ———
  const ynabGroups = live(ynab.category_groups, "category groups");
  const groupByYnabId = new Map(ynabGroups.map((g) => [g.id, g]));
  const isInternal = (groupId: string, name: string) => {
    const g = groupByYnabId.get(groupId);
    return g?.internal === true && g.name === name;
  };

  const groups: ImportGroup[] = [];
  const groupIdFor = new Map<string, string>();
  ynabGroups.forEach((g, index) => {
    // Cards work like chequing in Allot, so YNAB's card payment group isn't imported (§6.3).
    if (isInternal(g.id, INTERNAL_GROUP) || isInternal(g.id, CARD_PAYMENTS_GROUP)) return;
    const hiddenGroup = isInternal(g.id, HIDDEN_GROUP);
    const group: ImportGroup = {
      id: id("group", g.id),
      name: hiddenGroup ? "Hidden categories" : checkName(g.name, "A category group"),
      sort: index,
      hidden: g.hidden || hiddenGroup,
      system: null,
    };
    groups.push(group);
    groupIdFor.set(g.id, group.id);
  });
  const incomeGroup: ImportGroup = {
    id: id("group", "income"),
    name: "Income",
    sort: 1_000_000,
    hidden: false,
    system: "income",
  };
  groups.push(incomeGroup);
  const income: ImportCategory = {
    id: id("category", "income"),
    ynabId: null,
    groupId: incomeGroup.id,
    name: "Income",
    role: "income",
    sort: 0,
    hidden: false,
  };

  /** What a YNAB category ID becomes on a line: an Allot category, none (uncategorized), or a problem. */
  const lineCategory = new Map<string, string | null>();
  const categories: ImportCategory[] = [income];
  const categoryByYnabId = new Map<string, ImportCategory>();
  const unsupported = new Set<string>();
  /** YNAB's card payment categories, by ID: lines in them come in needing a category. */
  const paymentCategories = new Map<string, string>();
  const sortInGroup = new Map<string, number>();
  for (const c of live(ynab.categories, "categories")) {
    if (isInternal(c.category_group_id, INTERNAL_GROUP)) {
      if (c.name === READY_TO_ASSIGN) {
        lineCategory.set(c.id, income.id);
        categoryByYnabId.set(c.id, income);
        income.ynabId = c.id;
      } else if (c.name === UNCATEGORISED) {
        lineCategory.set(c.id, null);
      } else {
        // "Deferred Income SubCategory" (from YNAB 4) and anything else of YNAB's: fine while unused.
        unsupported.add(c.id);
      }
      continue;
    }
    if (isInternal(c.category_group_id, CARD_PAYMENTS_GROUP)) {
      paymentCategories.set(c.id, c.name.trim());
      lineCategory.set(c.id, null);
      continue;
    }
    const groupId = groupIdFor.get(c.category_group_id);
    if (!groupId) {
      errors.add(
        "category_group",
        "Some categories are in a group that isn't in the file. Get the plan from YNAB again.",
        c.name,
      );
      continue;
    }
    const sort = sortInGroup.get(groupId) ?? 0;
    sortInGroup.set(groupId, sort + 1);
    const category: ImportCategory = {
      id: id("category", c.id),
      ynabId: c.id,
      groupId,
      name: checkName(c.name, `A category in ${groupByYnabId.get(c.category_group_id)?.name.trim() || "a group"}`),
      role: "spending",
      sort,
      hidden: c.hidden || isInternal(c.category_group_id, HIDDEN_GROUP),
    };
    categories.push(category);
    categoryByYnabId.set(c.id, category);
    lineCategory.set(c.id, category.id);
    if (c.goal_type && !category.hidden) {
      warnings.add(
        "targets",
        "Targets aren't imported. You can give categories a monthly target in Allot afterwards.",
        category.name,
      );
    }
    if (c.note)
      warnings.add("category_notes", "Category notes aren't kept: Allot categories don't have notes.", c.name);
  }

  // ——— Payees: one per name, since Allot payee names are unique in a plan ———
  const payees: ImportPayee[] = [];
  const payeeIdFor = new Map<string, string>();
  const payeeByName = new Map<string, ImportPayee>();
  for (const p of live(ynab.payees, "payees")) {
    if (p.transfer_account_id) continue; // YNAB's "Transfer : account" payees: Allot transfers have none.
    const name = p.name.trim();
    if (!name) continue;
    let payee = payeeByName.get(name);
    if (payee) {
      warnings.add("payees_merged", "Payees with the same name are combined into one.", name);
    } else {
      payee = { id: id("payee", p.id), ynabId: p.id, name: checkName(name, "A payee") };
      payees.push(payee);
      payeeByName.set(name, payee);
    }
    payeeIdFor.set(p.id, payee.id);
  }

  // ——— Transactions and lines ———
  const ynabTransactions = live(ynab.transactions, "transactions");
  const subsByTransaction = new Map<string, typeof ynab.subtransactions>();
  for (const s of live(ynab.subtransactions, "split lines")) {
    let list = subsByTransaction.get(s.transaction_id);
    if (!list) subsByTransaction.set(s.transaction_id, (list = []));
    list.push(s);
  }
  const ynabTransactionById = new Map(ynabTransactions.map((t) => [t.id, t]));
  const transactionIdFor = (ynabId: string, date: string) => id("transaction", ynabId, timeOfDate(date));

  const resolveCategory = (ynabCategoryId: string | null, example: string): string | null => {
    if (ynabCategoryId === null) return null;
    const mapped = lineCategory.get(ynabCategoryId);
    if (mapped !== undefined) return mapped;
    if (unsupported.has(ynabCategoryId)) {
      errors.add(
        "internal_category",
        "Some transactions use a YNAB category Allot doesn't have, such as Deferred Income. Choose another category for them in YNAB.",
        example,
      );
    } else {
      errors.add(
        "unknown_category",
        "Some transactions use a category that isn't in the file. Get the plan from YNAB again.",
        example,
      );
    }
    return null;
  };

  const transactions: ImportTransaction[] = [];
  const lines: ImportLine[] = [];
  let transfers = 0;
  let splits = 0;
  for (const t of ynabTransactions) {
    const account = accountById.get(t.account_id);
    const example = describe(t, accountName(t.account_id));
    if (!account) {
      errors.add(
        "unknown_account",
        "Some transactions are in an account that isn't in the file. Get the plan from YNAB again.",
        example,
      );
      continue;
    }
    const amount = toCents(t.amount, example);
    const transactionId = transactionIdFor(t.id, t.date);

    // Transfers: the other side must be in the file and point back.
    let transferTransactionId: string | null = null;
    if (t.transfer_account_id) {
      const other = t.transfer_transaction_id ? ynabTransactionById.get(t.transfer_transaction_id) : undefined;
      if (
        !other ||
        other.transfer_transaction_id !== t.id ||
        other.amount !== -t.amount ||
        other.account_id !== t.transfer_account_id
      ) {
        errors.add(
          "transfer_unpaired",
          "Some transfers don't have a matching other side. Delete them in YNAB and enter them again.",
          example,
        );
      } else {
        transferTransactionId = transactionIdFor(other.id, other.date);
        if (other.date !== t.date)
          warnings.add(
            "transfer_dates",
            "Some transfers have different dates on each side. Allot keeps both dates.",
            example,
          );
      }
      transfers++;
    }

    // Lines: the split lines, or one line with the transaction's category.
    const subs = subsByTransaction.get(t.id);
    let lineInputs: { categoryId: string | null; amount: Cents; memo: string | null }[];
    if (subs && subs.length > 0) {
      splits++;
      checkLineCount(subs.length, example);
      // A transfer to or from a tracking account can split its budget side across categories, like any
      // transaction there. Between budget accounts a transfer has no category, so a split means nothing.
      const other = t.transfer_account_id ? accountById.get(t.transfer_account_id) : undefined;
      if (transferTransactionId && (!account.onBudget || other?.onBudget)) {
        errors.add(
          "split_transfer",
          "Some transfers between budget accounts are split, which Allot can't import. Delete them in YNAB and enter them again without the split.",
          example,
        );
      }
      if (subs.some((s) => s.transfer_account_id)) {
        errors.add(
          "split_with_transfer",
          "Some splits have a transfer in one of their lines, which Allot can't import. Take the transfer out of the split in YNAB, and enter it as its own transaction.",
          example,
        );
      }
      if (subs.some((s) => s.payee_id)) {
        warnings.add(
          "split_line_payees",
          "Payees on split lines aren't kept: in Allot the payee belongs to the whole transaction.",
          example,
        );
      }
      lineInputs = subs.map((s) => ({
        categoryId: resolveCategory(s.category_id, example),
        amount: toCents(s.amount, example),
        memo: memoText(s.memo, example),
      }));
      if (subs.reduce((sum, s) => sum + s.amount, 0) !== t.amount) {
        errors.add(
          "split_total",
          "Some splits have lines that don't add up to the transaction. Correct the amounts in YNAB.",
          example,
        );
      }
    } else {
      lineInputs = [{ categoryId: resolveCategory(t.category_id, example), amount, memo: null }];
    }
    const lineYnabCategories = subs && subs.length > 0 ? subs.map((x) => x.category_id) : [t.category_id];

    // Allot's rules for categories on lines (services/transactions.ts).
    if (!account.onBudget && lineInputs.some((l) => l.categoryId !== null)) {
      warnings.add(
        "tracking_category",
        "Some transactions in tracking accounts have a category in YNAB. YNAB leaves them out of the plan, so Allot imports them with no category.",
        example,
      );
      for (const l of lineInputs) l.categoryId = null;
    }
    const otherAccount = t.transfer_account_id ? accountById.get(t.transfer_account_id) : undefined;
    if (
      transferTransactionId &&
      account.onBudget &&
      otherAccount?.onBudget &&
      lineInputs.some((l) => l.categoryId !== null)
    ) {
      errors.add(
        "transfer_category",
        "Some transfers between budget accounts have a category, which Allot doesn't keep. Delete them in YNAB and enter them again.",
        example,
      );
    }
    if (
      account.onBudget &&
      !transferTransactionId &&
      lineYnabCategories.some((c) => c !== null && paymentCategories.has(c))
    ) {
      warnings.add(
        "payment_category_line",
        "Some transactions use a card payment category in YNAB. Allot has no payment categories, so they come in needing a category.",
        example,
      );
    }

    if (!t.approved)
      warnings.add("to_approve", "Transactions not yet approved in YNAB come in waiting for approval.", example);
    const betweenBudgetAccounts = transferTransactionId !== null && otherAccount?.onBudget;
    if (account.onBudget && !betweenBudgetAccounts && lineInputs.some((l) => l.categoryId === null)) {
      warnings.add("uncategorised", "Some transactions have no category. They come in needing one.", example);
    }

    transactions.push({
      id: transactionId,
      accountId: account.id,
      date: t.date,
      amount,
      payeeId: transferTransactionId || !t.payee_id ? null : (payeeIdFor.get(t.payee_id) ?? null),
      // The bank's own text can't be changed in YNAB, so a very long one is cut rather than refused.
      payeeRaw:
        (t.import_payee_name_original?.trim() || t.import_payee_name?.trim() || null)?.slice(
          0,
          IMPORT_LIMITS.payeeRaw,
        ) ?? null,
      memo: memoText(t.memo, example),
      cleared: t.cleared,
      needsReview: !t.approved,
      transferTransactionId,
      source: "ynab",
    });
    const month = monthOf(t.date);
    lineInputs.forEach((l, index) => {
      lines.push({ id: id("line", `${t.id}#${index}`, timeOfDate(t.date)), transactionId, ...l, month });
    });
  }

  // ——— Scheduled transactions ———
  const scheduledSubs = new Map<string, typeof ynab.scheduled_subtransactions>();
  for (const s of live(ynab.scheduled_subtransactions, "scheduled split lines")) {
    let list = scheduledSubs.get(s.scheduled_transaction_id);
    if (!list) scheduledSubs.set(s.scheduled_transaction_id, (list = []));
    list.push(s);
  }
  const scheduled: ImportScheduled[] = [];
  for (const s of live(ynab.scheduled_transactions, "scheduled transactions")) {
    const account = accountById.get(s.account_id);
    const example = `${s.date_next}, ${formatAmount(s.amount)}${account ? ` in ${account.name}` : ""}`;
    if (!account) {
      errors.add(
        "unknown_account",
        "Some transactions are in an account that isn't in the file. Get the plan from YNAB again.",
        example,
      );
      continue;
    }
    const subs = scheduledSubs.get(s.id);
    const transferAccount = s.transfer_account_id ? accountById.get(s.transfer_account_id) : undefined;
    if (s.transfer_account_id && !transferAccount) {
      errors.add(
        "unknown_account",
        "Some transactions are in an account that isn't in the file. Get the plan from YNAB again.",
        example,
      );
    }
    if (transferAccount && transferAccount === account) {
      errors.add(
        "scheduled_transfer",
        "Some scheduled transfers are to their own account. Change them in YNAB.",
        example,
      );
    }
    if (s.date_first > s.date_next) {
      errors.add(
        "scheduled_dates",
        "Some scheduled transactions start after their next date. Change the date in YNAB.",
        example,
      );
    }
    if (subs && subs.length > 0) {
      checkLineCount(subs.length, example);
      if (subs.reduce((sum, x) => sum + x.amount, 0) !== s.amount) {
        errors.add(
          "split_total",
          "Some splits have lines that don't add up to the transaction. Correct the amounts in YNAB.",
          example,
        );
      }
    }
    scheduled.push({
      id: id("scheduled", s.id),
      ynabId: s.id,
      accountId: account.id,
      transferAccountId: transferAccount?.id ?? null,
      firstDate: s.date_first,
      nextDate: s.date_next,
      frequency: s.frequency,
      amount: toCents(s.amount, example),
      payeeId: transferAccount || !s.payee_id ? null : (payeeIdFor.get(s.payee_id) ?? null),
      memo: memoText(s.memo, example),
      lines:
        subs && subs.length > 0
          ? subs.map((x, index) => ({
              id: id("scheduled-line", `${s.id}#${index}`),
              categoryId: resolveCategory(x.category_id, example),
              amount: toCents(x.amount, example),
              memo: memoText(x.memo, example),
            }))
          : [
              {
                id: id("scheduled-line", `${s.id}#0`),
                categoryId: account.onBudget ? resolveCategory(s.category_id, example) : null,
                amount: toCents(s.amount, example),
                memo: null,
              },
            ],
    });
  }

  // ——— Monthly plan history ———
  const assignments: ImportAssignment[] = [];
  const monthNotes: ImportMonthNote[] = [];
  const figures: YnabFigures = {
    accounts: [],
    categoryMonths: [],
    paymentCategoryMonths: [],
    uncategorisedMonths: [],
    months: [],
  };
  const months = live(ynab.months, "months").sort((a, b) => a.month.localeCompare(b.month));
  for (const m of months) {
    const month = ynabMonth(m.month);
    const note = m.note?.trim();
    if (note) {
      if (note.length > NOTES_MAX)
        errors.add(
          "note_long",
          `Some month notes are longer than ${NOTES_MAX.toLocaleString("en-CA")} characters. Shorten them in YNAB.`,
          month,
        );
      monthNotes.push({ month, notes: note });
    }
    figures.months.push({
      month,
      income: toCents(m.income, month),
      assigned: toCents(m.budgeted, month),
      activity: toCents(m.activity, month),
      toBeBudgeted: toCents(m.to_be_budgeted, month),
    });
    for (const c of m.categories) {
      if (c.deleted) continue;
      const example = `${month}, ${c.name}`;
      const payment = paymentCategories.get(c.id);
      if (payment !== undefined) {
        const assigned = toCents(c.budgeted, example);
        if (assigned !== 0) {
          warnings.add(
            "payment_assigned",
            "Money assigned to YNAB's card payment categories isn't imported: Allot has none.",
            example,
          );
        }
        figures.paymentCategoryMonths.push({
          month,
          name: payment,
          assigned,
          activity: toCents(c.activity, example),
          available: toCents(c.balance, example),
        });
        continue;
      }
      const category = categoryByYnabId.get(c.id);
      if (lineCategory.get(c.id) === null) {
        figures.uncategorisedMonths.push({
          month,
          activity: toCents(c.activity, example),
          available: toCents(c.balance, example),
        });
      }
      if (!category || category.role === "income") {
        if (c.budgeted !== 0)
          errors.add(
            "assigned_internal",
            "Some money is assigned to one of YNAB's own categories. Move it to another category in YNAB.",
            example,
          );
        continue;
      }
      const assigned = toCents(c.budgeted, example);
      if (assigned !== 0) assignments.push({ month, categoryId: category.id, amount: assigned });
      figures.categoryMonths.push({
        month,
        categoryId: category.id,
        assigned,
        activity: toCents(c.activity, example),
        available: toCents(c.balance, example),
      });
    }
  }
  for (const a of ynabAccounts) {
    const account = accountById.get(a.id);
    if (!account) continue;
    figures.accounts.push({
      accountId: account.id,
      balance: toCents(a.balance, a.name),
      cleared: toCents(a.cleared_balance, a.name),
    });
  }

  // Stable IDs must all differ. A clash is astronomically unlikely, but it would lose a row silently.
  const seen = new Set<string>();
  for (const row of [
    ...accounts,
    ...groups,
    ...categories,
    ...payees,
    ...transactions,
    ...lines,
    ...scheduled,
    ...scheduled.flatMap((s) => s.lines),
  ]) {
    if (seen.has(row.id))
      errors.add("id_clash", "Two rows were given the same ID. Report this: the import can't go ahead.", row.id);
    seen.add(row.id);
  }

  if (errors.size > 0) return { ok: false, errors: errors.list(), warnings: warnings.list() };

  const monthList = figures.months.map((m) => m.month);
  return {
    ok: true,
    warnings: warnings.list(),
    plan: {
      accounts,
      groups,
      categories,
      payees,
      transactions,
      lines,
      scheduled,
      assignments,
      monthNotes,
      ynab: figures,
      counts: {
        budgetAccounts: accounts.filter((a) => a.onBudget).length,
        trackingAccounts: accounts.filter((a) => !a.onBudget).length,
        closedAccounts: accounts.filter((a) => a.closed).length,
        groups: groups.length,
        categories: categories.length,
        hiddenCategories: categories.filter((c) => c.hidden).length,
        payees: payees.length,
        transactions: transactions.length,
        transfers,
        splits,
        lines: lines.length,
        toApprove: transactions.filter((t) => t.needsReview).length,
        months: monthList.length,
        firstMonth: monthList[0] ?? null,
        lastMonth: monthList.at(-1) ?? null,
        assignments: assignments.length,
        scheduled: scheduled.length,
        monthNotes: monthNotes.length,
      },
    },
  };
}
