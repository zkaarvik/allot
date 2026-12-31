/**
 * A mapped plan as the upload's requests, in the order the Worker needs them (technical design §10.2):
 * accounts → groups and categories → payees → transactions with lines → scheduled → assigned and month
 * notes → monthly totals → finish. Each request's body matches the Worker's input for that path under
 * `plans/:planId/import/ynab/`.
 *
 * The browser works out everything here, the monthly totals included, because the Worker has 10 ms of
 * CPU time a request on Cloudflare's free plan. The whole upload is kept in the browser until it's
 * finished (`client/import/savedUpload.ts`), so it carries on with the same requests days later.
 */
import { isEmptyMonth, rebuild } from "../budget";
import type { Month } from "../months";
import type { MappedPlan } from "./map";
import { packFigures } from "./packFigures";
import { planDataOf } from "./verify";

/** Rows per request, and the most the Worker takes in one. */
export const BATCH_SIZES = {
  accounts: 500,
  categories: 1_000,
  payees: 1_000,
  transactions: 300,
  scheduled: 300,
  assignments: 1_000,
  totals: 1_000,
} as const;

/**
 * Rows the import writes in a day, for every plan together. Cloudflare's free plan allows 100,000 a day
 * and refuses every query past that, so this leaves room to use Allot meanwhile.
 */
export const IMPORT_ROWS_PER_DAY = 85_000;

/** Database rows written for each row of a kind, its indexes included (measured on local D1). */
const WRITES = {
  account: 3,
  group: 2,
  category: 2,
  payee: 3,
  transaction: 5,
  toApprove: 1,
  line: 5,
  scheduled: 3,
  scheduledLine: 3,
  assignment: 2,
  note: 2,
  categoryMonth: 2,
  planMonth: 2,
} as const;

export interface UploadRequest {
  path: "accounts" | "categories" | "payees" | "transactions" | "scheduled" | "assignments" | "totals";
  body: Record<string, unknown[]>;
  /** Database rows it writes, about: for the progress bar and the days it takes. */
  writes: number;
}

export interface ExpectedCounts {
  accounts: number;
  groups: number;
  categories: number;
  payees: number;
  transactions: number;
  lines: number;
  scheduled: number;
  scheduledLines: number;
  assignments: number;
  monthNotes: number;
}

/** The body of `finish`: the counts to check, and YNAB's own figures (`packFigures`) for the report. */
export interface FinishBody {
  expected: ExpectedCounts;
  figures: string;
  /** Missing in an upload a browser kept from before Allot sent it. */
  serverKnowledge?: number;
}

function chunks<T>(rows: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

/** `through` is the household's current month: the stored totals run to it, or to the last month with data. */
export function uploadRequests(plan: MappedPlan, through: Month): UploadRequest[] {
  const requests: UploadRequest[] = [];
  for (const accounts of chunks(plan.accounts, BATCH_SIZES.accounts)) {
    requests.push({ path: "accounts", body: { accounts }, writes: accounts.length * WRITES.account });
  }

  // Groups go with the first batch of categories, so every category's group is there before it.
  const categoryBatches = chunks(plan.categories, BATCH_SIZES.categories);
  if (categoryBatches.length === 0) categoryBatches.push([]);
  categoryBatches.forEach((categories, index) => {
    const groups = index === 0 ? plan.groups : [];
    if (groups.length + categories.length > 0) {
      requests.push({
        path: "categories",
        body: { groups, categories },
        writes: groups.length * WRITES.group + categories.length * WRITES.category,
      });
    }
  });

  for (const payees of chunks(plan.payees, BATCH_SIZES.payees)) {
    requests.push({ path: "payees", body: { payees }, writes: payees.length * WRITES.payee });
  }

  const linesOf = new Map<string, MappedPlan["lines"]>();
  for (const line of plan.lines) {
    let list = linesOf.get(line.transactionId);
    if (!list) linesOf.set(line.transactionId, (list = []));
    list.push(line);
  }
  for (const batch of chunks(plan.transactions, BATCH_SIZES.transactions)) {
    let writes = 0;
    const transactions = batch.map(({ source: _source, ...t }) => {
      const lines = (linesOf.get(t.id) ?? []).map(({ transactionId: _transactionId, ...l }) => l);
      writes += WRITES.transaction + (t.needsReview ? WRITES.toApprove : 0) + lines.length * WRITES.line;
      return { ...t, lines };
    });
    requests.push({ path: "transactions", body: { transactions }, writes });
  }

  for (const scheduled of chunks(plan.scheduled, BATCH_SIZES.scheduled)) {
    const writes = scheduled.reduce((n, t) => n + WRITES.scheduled + t.lines.length * WRITES.scheduledLine, 0);
    requests.push({ path: "scheduled", body: { scheduled }, writes });
  }

  const assignmentBatches = chunks(plan.assignments, BATCH_SIZES.assignments);
  if (assignmentBatches.length === 0 && plan.monthNotes.length > 0) assignmentBatches.push([]);
  assignmentBatches.forEach((assignments, index) => {
    const monthNotes = index === 0 ? plan.monthNotes : [];
    requests.push({
      path: "assignments",
      body: { assignments, monthNotes },
      writes: assignments.length * WRITES.assignment + monthNotes.length * WRITES.note,
    });
  });

  const totals = rebuild(planDataOf(plan), through);
  for (const planMonths of chunks(totals.planMonths, BATCH_SIZES.totals)) {
    requests.push({
      path: "totals",
      body: { planMonths, categoryMonths: [] },
      writes: planMonths.length * WRITES.planMonth,
    });
  }
  const stored = totals.categoryMonths.filter((row) => !isEmptyMonth(row));
  for (const categoryMonths of chunks(stored, BATCH_SIZES.totals)) {
    requests.push({
      path: "totals",
      body: { planMonths: [], categoryMonths },
      writes: categoryMonths.length * WRITES.categoryMonth,
    });
  }
  return requests;
}

/** What `finish` should find in the plan once every request has gone. */
export function expectedCounts(plan: MappedPlan): ExpectedCounts {
  return {
    accounts: plan.accounts.length,
    groups: plan.groups.length,
    categories: plan.categories.length,
    payees: plan.payees.length,
    transactions: plan.transactions.length,
    lines: plan.lines.length,
    scheduled: plan.scheduled.length,
    scheduledLines: plan.scheduled.reduce((n, t) => n + t.lines.length, 0),
    assignments: plan.assignments.length,
    monthNotes: plan.monthNotes.length,
  };
}

export function finishBody(plan: MappedPlan, serverKnowledge: number): FinishBody {
  return { expected: expectedCounts(plan), figures: packFigures(plan.ynab), serverKnowledge };
}

/** How many days (in UTC, today included) it takes to write `writes` rows, with `used` of today's already written. */
export function daysToWrite(writes: number, used: number, perDay = IMPORT_ROWS_PER_DAY): number {
  const today = Math.max(0, perDay - used);
  return writes <= today ? 1 : 1 + Math.ceil((writes - today) / perDay);
}
