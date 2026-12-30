/**
 * The budget engine (technical design §6, product plan §4). Pure: no I/O.
 *
 * For each category c and month m:
 *   carry(c, m)     = max(available(c, m−1), 0)        negatives reset (D2)
 *   available(c, m) = carry + assigned + activity
 * A category still negative at month end is overspent: the shortfall comes out of next month's
 * "Waiting for a job". Credit cards are budget accounts like chequing (product plan D1, §4.4): spending
 * on a card is activity in its category, and paying a card is a transfer that doesn't touch the plan.
 *
 * Lines that need a category (not transfers between budget accounts) are the activity of a virtual "Needs a category" category
 * (D19): it carries a positive balance, and a negative balance at month end is overspending like any
 * other. During the month it doesn't change "Waiting for a job".
 *
 * For the plan, each month stores the money that came in to date (`fundsToDate`). "Waiting for a job"
 * for month m is fundsToDate(m) minus everything ever assigned, in any month, so assigning ahead reduces
 * it now. The plan screen shows this month's figure whichever month is open, as YNAB does. It's worked out when read (`waitingForAJob`), so an assignment doesn't rewrite every month.
 * It can be negative: assigning ahead of income is allowed (D31).
 *
 * Two entry points share one loop: `rebuild` (from scratch) and `recalculateFrom` (from a month, given
 * the stored rows of the month before). Property tests check they always agree.
 */
import { type Cents, cents } from "./money";
import { addMonths, laterMonth, type Month, monthRange } from "./months";

export interface EngineAccount {
  id: string;
  /** Budget accounts (chequing, savings, cash, cards) feed the plan; tracking accounts don't. */
  onBudget: boolean;
}

export type CategoryRole =
  /** An ordinary category that money is assigned to and spent from. */
  | "spending"
  /** Income: lines in this category go to "Waiting for a job". */
  | "income";

export interface EngineCategory {
  id: string;
  role: CategoryRole;
}

export interface EngineLine {
  /** A transaction split into several lines that need a category counts once. */
  transactionId: string;
  accountId: string;
  /** Null for a transfer between budget accounts, or a line that needs a category. */
  categoryId: string | null;
  month: Month;
  amount: Cents;
  /** True for a line of a transfer whose two accounts are both budget accounts: it needs no category. */
  betweenBudgetAccounts: boolean;
}

/**
 * Many lines already added up, so a long history needn't be read line by line. It holds only lines that
 * affect the plan: in budget accounts, and without a category only when they need one (not transfers
 * between budget accounts).
 */
export interface EngineSum {
  /** Null for lines that need a category. */
  categoryId: string | null;
  month: Month;
  amount: Cents;
  /** How many transactions the lines are in. None of them may have other lines in `lines`. */
  transactions: number;
}

export interface EngineAssignment {
  categoryId: string;
  month: Month;
  amount: Cents;
}

export interface CategoryMonth {
  categoryId: string;
  month: Month;
  assigned: Cents;
  /** Transaction lines in the category. */
  activity: Cents;
  available: Cents;
  /** The shortfall at month end, taken from next month's "Waiting for a job". */
  overspent: Cents;
}

/** A row that's all zero isn't stored: a missing row means nothing happened and nothing is left. */
export function isEmptyMonth(row: Pick<CategoryMonth, "assigned" | "activity" | "available" | "overspent">): boolean {
  return row.assigned === 0 && row.activity === 0 && row.available === 0 && row.overspent === 0;
}

export interface PlanMonth {
  month: Month;
  income: Cents;
  /** Activity in lines that need a category this month. */
  uncategorised: Cents;
  /** What's left in "Needs a category" at month end; negative when it's overspent. */
  uncategorisedAvailable: Cents;
  /** Transactions this month that need a category. */
  uncategorisedCount: number;
  /** Assigned to all categories in this month. */
  assigned: Cents;
  /** Last month's overspending, taken from this month. */
  overspentIn: Cents;
  /** Income to date, less overspending to date. */
  fundsToDate: Cents;
}

export interface BudgetState {
  /** One row per category per month, for every month in the range, in month then category order. */
  categoryMonths: CategoryMonth[];
  planMonths: PlanMonth[];
}

export interface PlanData {
  accounts: readonly EngineAccount[];
  categories: readonly EngineCategory[];
  lines: readonly EngineLine[];
  /** Lines that aren't in `lines`, added up. */
  sums?: readonly EngineSum[];
  assignments: readonly EngineAssignment[];
}

/** The months a plan's lines and assignments are in. */
const monthsOf = (data: PlanData): Month[] =>
  [...data.lines, ...(data.sums ?? []), ...data.assignments].map((x) => x.month);

/** Whether a line changes the plan: not one in a tracking account, or a transfer between budget accounts. */
export const countsInPlan = (
  line: Pick<EngineLine, "categoryId" | "betweenBudgetAccounts">,
  onBudget: boolean,
): boolean => onBudget && (line.categoryId !== null || !line.betweenBudgetAccounts);

/** The last month the totals are kept for: `through`, or a later one with an assignment or a line that counts. */
function lastMonthOf(data: PlanData, through: Month): Month {
  const onBudget = new Set(data.accounts.filter((a) => a.onBudget).map((a) => a.id));
  const lines = data.lines.filter((l) => countsInPlan(l, onBudget.has(l.accountId)));
  return monthsOf({ ...data, lines }).reduce(laterMonth, through);
}

/** "Waiting for a job" in a month: money in to date, less everything ever assigned (product plan §4.2). */
export function waitingForAJob(planMonth: Pick<PlanMonth, "fundsToDate">, assignedEver: Cents): Cents {
  return cents(planMonth.fundsToDate - assignedEver);
}

/**
 * Recalculates every stored total from transactions and assignments alone, from the first month with
 * data (or `earliest`, if that's sooner, so a plan's stored range never starts later) through `through`, or
 * through the last month with data if that's later.
 */
export function rebuild(data: PlanData, through: Month, earliest?: Month): BudgetState {
  const months = monthsOf(data);
  const first = months.reduce(
    (a, b) => (b < a ? b : a),
    earliest !== undefined && earliest < through ? earliest : through,
  );
  const last = lastMonthOf(data, through);
  return compute(data, first, last, { available: new Map(), uncategorisedAvailable: 0, fundsToDate: 0 });
}

export interface PreviousMonth {
  /** The stored category rows of the month before `from`. A missing category counts as $0. */
  categoryMonths: readonly Pick<CategoryMonth, "categoryId" | "available">[];
  /** The stored plan row of the month before `from`, or null if there is none. */
  planMonth: Pick<PlanMonth, "fundsToDate" | "uncategorisedAvailable"> | null;
}

/** What the categories that aren't being recalculated add to a month. */
export interface OtherCategories {
  month: Month;
  assigned: Cents;
  overspent: Cents;
}

/**
 * Recalculates the totals from `from` to `through`, after a change in `from` or later.
 * `data` needs only the lines and assignments dated `from` or later.
 *
 * It can hold only the categories the change touches, with every income category: a category's months depend
 * on no other's. `others` then gives what the rest add to each month, from the month before `from`.
 */
export function recalculateFrom(
  data: PlanData,
  from: Month,
  through: Month,
  previous: PreviousMonth,
  others: readonly OtherCategories[] = [],
): BudgetState {
  const last = lastMonthOf(data, through);
  return compute(
    data,
    from,
    last,
    {
      available: new Map(previous.categoryMonths.map((r) => [r.categoryId, r.available])),
      uncategorisedAvailable: previous.planMonth?.uncategorisedAvailable ?? 0,
      fundsToDate: previous.planMonth?.fundsToDate ?? 0,
    },
    new Map(others.map((o) => [o.month, o])),
  );
}

interface Opening {
  /** Each category's Available at the end of the month before. */
  available: Map<string, number>;
  uncategorisedAvailable: number;
  fundsToDate: number;
}

interface MonthBucket {
  activity: Map<string, number>;
  assigned: Map<string, number>;
  income: number;
  uncategorised: number;
  /** The transactions with lines that need a category. */
  uncategorisedIn: Set<string>;
  /** How many more there are among the lines already added up. */
  uncategorisedInSums: number;
}

function add(map: Map<string, number>, key: string, amount: number) {
  map.set(key, (map.get(key) ?? 0) + amount);
}

/** The shortfall of a balance below $0. */
export const shortfall = (balance: number) => Math.max(-balance, 0);

function compute(
  data: PlanData,
  first: Month,
  last: Month,
  opening: Opening,
  others: ReadonlyMap<Month, OtherCategories> = new Map(),
): BudgetState {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const categories = new Map(data.categories.map((c) => [c.id, c]));
  const spending = data.categories.filter((c) => c.role === "spending");

  const buckets = new Map<Month, MonthBucket>();
  const bucket = (month: Month): MonthBucket => {
    if (month < first)
      throw new Error(`A line or assignment in ${month} is before the first month calculated, ${first}.`);
    let b = buckets.get(month);
    if (!b)
      buckets.set(
        month,
        (b = {
          activity: new Map(),
          assigned: new Map(),
          income: 0,
          uncategorised: 0,
          uncategorisedIn: new Set(),
          uncategorisedInSums: 0,
        }),
      );
    return b;
  };

  const addToCategory = (b: MonthBucket, categoryId: string, amount: number) => {
    const category = categories.get(categoryId);
    if (!category) throw new Error(`Line in unknown category ${categoryId}.`);
    if (category.role === "income") b.income += amount;
    else add(b.activity, categoryId, amount);
  };

  for (const line of data.lines) {
    const account = accounts.get(line.accountId);
    if (!account) throw new Error(`Line in unknown account ${line.accountId}.`);
    // Tracking accounts don't affect the plan; the budget side of a transfer carries the category, or needs one.
    if (!account.onBudget) continue;
    const b = bucket(line.month);
    if (line.categoryId === null) {
      // A transfer between budget accounts (paying a card included) doesn't change the plan.
      if (!line.betweenBudgetAccounts) {
        b.uncategorised += line.amount;
        b.uncategorisedIn.add(line.transactionId);
      }
      continue;
    }
    addToCategory(b, line.categoryId, line.amount);
  }

  for (const sum of data.sums ?? []) {
    const b = bucket(sum.month);
    if (sum.categoryId === null) {
      b.uncategorised += sum.amount;
      b.uncategorisedInSums += sum.transactions;
    } else addToCategory(b, sum.categoryId, sum.amount);
  }

  for (const a of data.assignments) {
    const category = categories.get(a.categoryId);
    if (!category) throw new Error(`Assignment to unknown category ${a.categoryId}.`);
    if (category.role === "income") throw new Error("Money can't be assigned to an income category.");
    add(bucket(a.month).assigned, a.categoryId, a.amount);
  }

  const available = new Map(opening.available);
  let uncategorisedAvailable = opening.uncategorisedAvailable;
  // Overspending is taken from the month after, so the month before `first` supplies this month's.
  let overspentIn = shortfall(uncategorisedAvailable) + (others.get(monthBefore(first))?.overspent ?? 0);
  for (const balance of available.values()) overspentIn += shortfall(balance);
  let fundsToDate = opening.fundsToDate;
  const categoryMonths: CategoryMonth[] = [];
  const planMonths: PlanMonth[] = [];

  for (const month of monthRange(first, last)) {
    const b = buckets.get(month);
    const rest = others.get(month);
    let assignedTotal: number = rest?.assigned ?? 0;
    let overspentOut: number = rest?.overspent ?? 0;

    for (const c of spending) {
      const assigned = b?.assigned.get(c.id) ?? 0;
      const activity = b?.activity.get(c.id) ?? 0;
      const balance = Math.max(available.get(c.id) ?? 0, 0) + assigned + activity;
      available.set(c.id, balance);
      assignedTotal += assigned;
      overspentOut += shortfall(balance);
      categoryMonths.push({
        categoryId: c.id,
        month,
        assigned: cents(assigned),
        activity: cents(activity),
        available: cents(balance),
        overspent: cents(shortfall(balance)),
      });
    }

    const uncategorised = b?.uncategorised ?? 0;
    uncategorisedAvailable = Math.max(uncategorisedAvailable, 0) + uncategorised;
    overspentOut += shortfall(uncategorisedAvailable);

    const income = b?.income ?? 0;
    fundsToDate += income - overspentIn;
    planMonths.push({
      month,
      income: cents(income),
      uncategorised: cents(uncategorised),
      uncategorisedAvailable: cents(uncategorisedAvailable),
      uncategorisedCount: b ? b.uncategorisedIn.size + b.uncategorisedInSums : 0,
      assigned: cents(assignedTotal),
      overspentIn: cents(overspentIn),
      fundsToDate: cents(fundsToDate),
    });
    overspentIn = overspentOut;
  }

  return { categoryMonths, planMonths };
}

/** The month before, for reading the stored rows that `recalculateFrom` starts from. */
export function monthBefore(month: Month): Month {
  return addMonths(month, -1);
}

/**
 * How much of a category's money for the month is still available, from 0 to 1: the slot's fill.
 * The money for the month is what carried in plus what was assigned (or what's available, if refunds
 * pushed it higher).
 */
export function fundedShare(row: Pick<CategoryMonth, "available" | "assigned" | "activity">): number {
  const carried = row.available - row.assigned - row.activity;
  const money = Math.max(carried + row.assigned, row.available);
  if (money <= 0 || row.available <= 0) return 0;
  return Math.round((row.available / money) * 1000) / 1000;
}
