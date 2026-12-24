/**
 * The shape of a YNAB full-plan export (`GET /v1/plans/{plan_id}`, saved by `npm run ynab:export`),
 * as far as the import uses it (technical design §10). Fields the import doesn't use are left out and
 * stripped when parsing. Amounts are YNAB milliunits; `map.ts` turns them into cents.
 *
 * The schema is strict about what the mapping depends on (known account types, cleared states and
 * scheduled frequencies, date formats, whole milliunits), so a surprise fails here with a path to the
 * field instead of turning into wrong numbers later. Checks across rows (references, transfer pairs,
 * splits adding up) belong to the mapping, which can explain them.
 */
import { z } from "zod";

const id = z.string().min(1);
/** A calendar date, "2026-12-14". */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date like 2026-12-14.");
/** The first day of a month, "2026-12-01". */
const month = z.string().regex(/^\d{4}-\d{2}-01$/, "Expected a month like 2026-12-01.");
/** YNAB amounts are integers in thousandths of the currency unit. */
const milliunits = z.number().int();
const text = z.string().nullable();

export const ynabAccountTypes = [
  "checking",
  "savings",
  "cash",
  "creditCard",
  "lineOfCredit",
  "otherAsset",
  "otherLiability",
  "mortgage",
  "autoLoan",
  "studentLoan",
  "personalLoan",
  "medicalDebt",
  "otherDebt",
] as const;

export const ynabClearedStates = ["uncleared", "cleared", "reconciled"] as const;

export const ynabFrequencies = [
  "never",
  "daily",
  "weekly",
  "everyOtherWeek",
  "twiceAMonth",
  "every4Weeks",
  "monthly",
  "everyOtherMonth",
  "every3Months",
  "every4Months",
  "twiceAYear",
  "yearly",
  "everyOtherYear",
] as const;

export const ynabAccountSchema = z.object({
  id,
  name: z.string(),
  type: z.enum(ynabAccountTypes),
  on_budget: z.boolean(),
  closed: z.boolean(),
  note: text,
  balance: milliunits,
  cleared_balance: milliunits,
  uncleared_balance: milliunits,
  transfer_payee_id: id.nullable(),
  deleted: z.boolean(),
});

export const ynabPayeeSchema = z.object({
  id,
  name: z.string(),
  /** Set on the payee YNAB keeps for transfers to that account. */
  transfer_account_id: id.nullable(),
  deleted: z.boolean(),
});

export const ynabCategoryGroupSchema = z.object({
  id,
  name: z.string(),
  hidden: z.boolean(),
  /** YNAB's own groups: "Internal Master Category", "Credit Card Payments", "Hidden Categories". */
  internal: z.boolean().optional(),
  deleted: z.boolean(),
});

/** A category, both in the plan's list (this month's figures) and in each month. */
export const ynabCategorySchema = z.object({
  id,
  category_group_id: id,
  name: z.string(),
  hidden: z.boolean(),
  /** YNAB's own categories: "Inflow: Ready to Assign", "Uncategorized", "Deferred Income SubCategory". */
  internal: z.boolean().optional(),
  note: text,
  budgeted: milliunits,
  activity: milliunits,
  balance: milliunits,
  deleted: z.boolean(),
});

export const ynabMonthSchema = z.object({
  month,
  note: text,
  income: milliunits,
  budgeted: milliunits,
  activity: milliunits,
  to_be_budgeted: milliunits,
  deleted: z.boolean(),
  /** Only categories that existed in that month are listed. */
  categories: z.array(ynabCategorySchema),
});

export const ynabTransactionSchema = z.object({
  id,
  date,
  amount: milliunits,
  memo: text,
  cleared: z.enum(ynabClearedStates),
  approved: z.boolean(),
  account_id: id,
  payee_id: id.nullable(),
  /** Null on transfers between budget accounts and in tracking accounts. On a split it is YNAB's
   * split marker, which isn't in the categories list: the lines are in `subtransactions`. */
  category_id: id.nullable(),
  transfer_account_id: id.nullable(),
  transfer_transaction_id: id.nullable(),
  import_id: text,
  import_payee_name: text,
  import_payee_name_original: text,
  deleted: z.boolean(),
});

export const ynabSubtransactionSchema = z.object({
  id,
  transaction_id: id,
  amount: milliunits,
  memo: text,
  payee_id: id.nullable(),
  category_id: id.nullable(),
  transfer_account_id: id.nullable(),
  deleted: z.boolean(),
});

export const ynabScheduledTransactionSchema = z.object({
  id,
  date_first: date,
  date_next: date,
  frequency: z.enum(ynabFrequencies),
  amount: milliunits,
  memo: text,
  account_id: id,
  payee_id: id.nullable(),
  category_id: id.nullable(),
  transfer_account_id: id.nullable(),
  deleted: z.boolean(),
});

export const ynabScheduledSubtransactionSchema = z.object({
  id,
  scheduled_transaction_id: id,
  amount: milliunits,
  memo: text,
  payee_id: id.nullable(),
  category_id: id.nullable(),
  transfer_account_id: id.nullable(),
  deleted: z.boolean(),
});

export const ynabPlanSchema = z.object({
  id,
  name: z.string(),
  first_month: month,
  last_month: month,
  currency_format: z.object({ iso_code: z.string(), decimal_digits: z.number().int() }),
  accounts: z.array(ynabAccountSchema),
  payees: z.array(ynabPayeeSchema),
  category_groups: z.array(ynabCategoryGroupSchema),
  /** With whether each has a target, to say those aren't imported. */
  categories: z.array(ynabCategorySchema.extend({ goal_type: text.optional() })),
  months: z.array(ynabMonthSchema),
  transactions: z.array(ynabTransactionSchema),
  subtransactions: z.array(ynabSubtransactionSchema),
  scheduled_transactions: z.array(ynabScheduledTransactionSchema),
  scheduled_subtransactions: z.array(ynabScheduledSubtransactionSchema),
});

/** The whole file as `npm run ynab:export` saves it. */
export const ynabExportSchema = z.object({
  data: z.object({
    server_knowledge: z.number().int(),
    plan: ynabPlanSchema,
  }),
});

export type YnabFrequency = (typeof ynabFrequencies)[number];
export type YnabPlan = z.infer<typeof ynabPlanSchema>;
export type YnabAccount = z.infer<typeof ynabAccountSchema>;
export type YnabTransaction = z.infer<typeof ynabTransactionSchema>;

export type ParseYnabExportResult =
  | { ok: true; plan: YnabPlan; serverKnowledge: number }
  | { ok: false; problems: string[] };

/** The most problems listed when a file doesn't fit; the rest are counted. */
const MAX_PROBLEMS = 20;

/** Parses an export file's text. Problems name the place in the file, such as `transactions.41.date`. */
export function parseYnabExport(fileText: string): ParseYnabExportResult {
  let json: unknown;
  try {
    json = JSON.parse(fileText);
  } catch {
    return {
      ok: false,
      problems: ["This file isn't JSON. Choose a file saved by npm run ynab:export: YNAB's own export can't be read."],
    };
  }
  const result = ynabExportSchema.safeParse(json);
  if (result.success) {
    return { ok: true, plan: result.data.data.plan, serverKnowledge: result.data.data.server_knowledge };
  }
  const problems = result.error.issues.map((issue) => {
    const path = issue.path.join(".").replace(/^data\.plan\./, "");
    return `${path || "File"}: ${issue.message}`;
  });
  const extra = problems.length - MAX_PROBLEMS;
  return {
    ok: false,
    problems: extra > 0 ? [...problems.slice(0, MAX_PROBLEMS), `And ${extra} more.`] : problems,
  };
}
