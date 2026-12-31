/** Reads for accounts, categories, the register and the activity list. */
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or, type SQL, sql, type SQLWrapper } from "drizzle-orm";
import { alias, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import * as s from "../../db/schema";
import { accentsFor, caseVariants, NEEDS_CATEGORY, type SearchWord, withoutAccents } from "../../domain/registerSearch";
import { among, checked, isPending, notReconciled } from "../chunks";
import type { Db } from "../env";
import { takesOverFrom } from "../services/bankStart";
import { together } from "../together";

/**
 * Every account with its stored balance, cleared balance and count of transactions to approve (D30).
 * Budget accounts first, then tracking accounts.
 */
export const accountList = async (db: Db, planId: string) => accountListQuery(db, planId);

export function accountListQuery(db: Db, planId: string) {
  return db
    .select({
      id: s.accounts.id,
      name: s.accounts.name,
      kind: s.accounts.kind,
      onBudget: s.accounts.onBudget,
      closed: s.accounts.closed,
      sort: s.accounts.sort,
      lastReconciledAt: s.accounts.lastReconciledAt,
      balance: sql<number>`coalesce(${s.accountTotals.balance}, 0)`,
      clearedBalance: sql<number>`coalesce(${s.accountTotals.clearedBalance}, 0)`,
      toApprove: sql<number>`coalesce(${s.accountTotals.toApprove}, 0)`,
      /** Where its first bank takes over from YNAB; null when that's chosen on linking. */
      bankFrom: takesOverFrom,
    })
    .from(s.accounts)
    .leftJoin(s.accountTotals, eq(s.accountTotals.accountId, s.accounts.id))
    .where(eq(s.accounts.planId, planId))
    .orderBy(desc(s.accounts.onBudget), asc(s.accounts.sort), asc(s.accounts.name));
}

/** Groups and their categories, hidden ones included, for pickers and settings. Read in one trip to the database. */
export async function categoryList(db: Db, planId: string) {
  const { groups, categories } = await together(db, {
    groups: db
      .select()
      .from(s.categoryGroups)
      .where(and(eq(s.categoryGroups.planId, planId), isNull(s.categoryGroups.deletedAt)))
      .orderBy(asc(s.categoryGroups.sort), asc(s.categoryGroups.name)),
    categories: db
      .select({
        id: s.categories.id,
        groupId: s.categories.groupId,
        name: s.categories.name,
        role: s.categories.role,
        hidden: s.categories.hidden,
        monthlyTarget: s.categories.monthlyTarget,
      })
      .from(s.categories)
      .where(and(eq(s.categories.planId, planId), isNull(s.categories.deletedAt)))
      .orderBy(asc(s.categories.sort), asc(s.categories.name)),
  });
  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    system: g.system,
    hidden: g.hidden,
    categories: categories.filter((c) => c.groupId === g.id),
  }));
}

/** The payees on the plan's transactions, by name, for filling in while typing (product plan §5.3). */
export async function payeeList(db: Db, planId: string) {
  return db
    .select({ id: s.payees.id, name: s.payees.name })
    .from(s.payees)
    .where(
      and(
        eq(s.payees.planId, planId),
        // One left behind by a corrected typo isn't worth suggesting.
        sql`exists (select 1 from transactions t where t.payee_id = ${s.payees.id} and t.deleted_at is null)`,
      ),
    )
    .orderBy(asc(s.payees.name));
}

/** The category a payee was last given: from its newest approved transaction that isn't split, in a category still in use. */
export async function lastCategory(db: Db, planId: string, payeeId: string): Promise<string | null> {
  const [found] = await db
    .select({ categoryId: s.transactionLines.categoryId })
    .from(s.transactions)
    .innerJoin(s.transactionLines, eq(s.transactionLines.transactionId, s.transactions.id))
    .innerJoin(s.categories, eq(s.categories.id, s.transactionLines.categoryId))
    .where(
      and(
        eq(s.transactions.payeeId, payeeId),
        // Or SQLite goes back through the whole plan by date until it meets the payee.
        checked(s.transactions.planId, planId),
        eq(s.transactions.needsReview, false),
        isNull(s.transactions.deletedAt),
        isNull(s.transactions.transferTransactionId),
        isNull(s.categories.deletedAt),
        eq(s.categories.hidden, false),
        sql`(select count(*) from transaction_lines l where l.transaction_id = ${s.transactions.id}) = 1`,
      ),
    )
    .orderBy(desc(s.transactions.date), desc(s.transactions.id))
    .limit(1);
  return found?.categoryId ?? null;
}

/** A line's shared item, if it's ticked shared: its state comes from its tab (technical design §11). */
export const lineShared = {
  // Named, as a batch can't tell it from the line's own `id`.
  sharedItemId: sql<string | null>`${s.sharedItems.id}`.as("shared_item_id"),
  sharedState: sql<
    "to_share" | "on_tab" | "settled" | null
  >`case when ${s.sharedItems.id} is null then null when ${s.sharedItems.tabId} is null then 'to_share' when ${s.tabs.status} = 'open' then 'on_tab' else 'settled' end`,
  sharedAmount: s.sharedItems.sharedAmount,
  payerShareBps: s.sharedItems.payerShareBps,
  sharedCategoryId: s.sharedItems.sharedCategoryId,
};

type SharedColumns = {
  sharedItemId: string | null;
  sharedState: "to_share" | "on_tab" | "settled" | null;
  sharedAmount: number | null;
  payerShareBps: number | null;
  sharedCategoryId: string | null;
};

/** Folds the shared columns into one `shared` field, null for a line that isn't shared. */
export function withShared<T extends SharedColumns>({
  sharedItemId,
  sharedState,
  sharedAmount,
  payerShareBps,
  sharedCategoryId,
  ...line
}: T) {
  return {
    ...line,
    shared:
      sharedItemId && sharedState
        ? {
            id: sharedItemId,
            state: sharedState,
            sharedAmount: sharedAmount ?? 0,
            payerShareBps: payerShareBps ?? 0,
            sharedCategoryId,
          }
        : null,
  };
}

/**
 * The lines of a transfer's other side, none for what isn't one. Its categories are on its budget side only, so
 * the tracking side reads them from there.
 */
export const transferLines = (otherId: SQLWrapper) =>
  sql`(select json_group_array(json_object('id', id, 'categoryId', category_id, 'amount', amount, 'memo', memo)) from transaction_lines where transaction_id = ${otherId})`.mapWith(
    (lines: string) => JSON.parse(lines) as Pick<s.TransactionLine, "id" | "categoryId" | "amount" | "memo">[],
  );

/** At most this many transactions per page, so a page's line lookup stays within D1's 100 bound values. */
export const REGISTER_PAGE_LIMIT = 90;

/** What a register can be narrowed to (product plan §5.3). Each one left out, or empty, matches everything. */
export interface RegisterFilters {
  search?: SearchWord[] | undefined;
  /** Category ids; `NEEDS_CATEGORY` stands for transactions that still need one. */
  categories?: string[] | undefined;
  accounts?: string[] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** The transaction's amount in minor units, whatever its direction. */
  min?: number | undefined;
  max?: number | undefined;
  status?: "uncleared" | "cleared" | "reconciled" | "pending" | undefined;
  shared?: "to_share" | "on_tab" | "settled" | undefined;
}

const other = alias(s.transactions, "other");
const otherAccount = alias(s.accounts, "other_account");

/** That a transaction has a line (`tl`) like this. */
const linesWith = (planId: string, line: SQL) =>
  sql`${s.transactions.id} in (select tl.transaction_id from transaction_lines tl where tl.plan_id = ${planId} and (${line}))`;

/**
 * That a transaction needs a category, by the same rule as `needsCategory`: a transfer needs one only between a budget
 * and a tracking account. `otherOnBudget` is whether its other side's account is a budget one, null when it has none.
 */
export const stillNeedsCategory = (planId: string, otherOnBudget: SQL | SQLiteColumn) => sql`(
  exists (select 1 from accounts a where a.id = ${s.transactions.accountId} and a.on_budget = 1)
  and coalesce(${otherOnBudget}, 0) = 0
  and ${linesWith(planId, sql`tl.category_id is null`)}
)`;

/** How many letters `foldedText` replaces at each step: more would nest deeper than D1 allows, 100 in all. */
const LETTERS_AT_ONCE = 16;

/**
 * A text in small letters, with these accented letters made plain. SQLite can't take accents off, so each one is
 * replaced in turn: only those that matter to the word looked for, and only in a text with more than ASCII in it,
 * which has more bytes than characters. A recursive query takes them a few at a time, since D1 limits how deeply
 * calls nest, and counts each step as a row read. The letters are our own list, written into the query for D1's
 * limit of 100 bound values.
 */
function foldedText(text: SQL, accents: ReturnType<typeof accentsFor>): SQL {
  const lower = sql`lower(coalesce(${text}, ''))`;
  if (accents.length === 0) return lower;
  const from = sql.raw(`'${accents.map(([accented]) => accented).join("")}'`);
  const to = sql.raw(`'${accents.map(([, plain]) => plain).join("")}'`);
  const count = sql.raw(String(accents.length));
  // Past the last letter there's nothing to replace, which leaves the text as it is.
  let step = "t";
  for (let n = 0; n < Math.min(LETTERS_AT_ONCE, accents.length); n++)
    step = `replace(${step}, substr(a, i + ${n}, 1), substr(b, i + ${n}, 1))`;
  const plain = sql`(
    with recursive folded(t, i, a, b) as (
      select ${lower}, 1, ${from}, ${to}
      union all
      select ${sql.raw(step)}, i + ${sql.raw(String(LETTERS_AT_ONCE))}, a, b from folded where i <= ${count}
    )
    select t from folded where i > ${count}
  )`;
  return sql`case when length(${text}) < length(cast(${text} as blob)) then ${plain} else ${lower} end`;
}

/**
 * The filters as conditions. What's on the lines, payees and categories is looked up once, as a list of the
 * transactions it's on, rather than for each transaction in turn: that reads each row once.
 */
function filterConditions(planId: string, filters: RegisterFilters): SQL[] {
  const t = s.transactions;
  const found: (SQL | undefined)[] = [];
  const { search, categories, accounts, from, to, min, max, status, shared } = filters;

  if (search && search.length > 0) {
    // A row's own text: the bank's, the memo, and who a transfer is with.
    const own = sql`coalesce(${t.payeeRaw}, '') || char(10) || coalesce(${t.memo}, '') || char(10) ||
      coalesce(case when ${t.amount} < 0 then 'transfer to ' else 'transfer from ' end || ${otherAccount.name}, '')`;
    for (const { text: word, amount } of search) {
      // `instr` rather than LIKE: D1 limits LIKE patterns to 50 bytes, and "%" and "_" need no escaping.
      // `lower` only knows A to Z, so a word with other letters is looked for in each case. As one JSON value, for D1's limit of 100.
      const plainWord = withoutAccents(word);
      const variants = caseVariants(plainWord);
      const accents = accentsFor(plainWord);
      const has = (text: SQL) => {
        const folded = foldedText(text, accents);
        return variants.length === 1
          ? sql`instr(${folded}, ${variants[0]!}) > 0`
          : sql`exists (select 1 from json_each(${JSON.stringify(variants)}) v where instr(${folded}, v.value) > 0)`;
      };
      // The amounts are whole numbers, written into the query: eight words' worth of bound values would pass D1's 100.
      const isAmount = (column: SQL) =>
        amount
          ? sql` or abs(${column}) between ${sql.raw(String(amount.from))} and ${sql.raw(String(amount.to))}`
          : sql``;
      found.push(sql`(
        ${has(own)}${isAmount(sql`${t.amount}`)}
        or ${t.payeeId} in (select p.id from payees p where p.plan_id = ${planId} and ${has(sql`p.name`)})
        or ${linesWith(planId, sql`${has(sql`tl.memo`)}${isAmount(sql`tl.amount`)} or tl.category_id in (select c.id from categories c where c.plan_id = ${planId} and ${has(sql`c.name`)})`)}
      )`);
    }
  }
  if (categories && categories.length > 0) {
    const named = linesWith(planId, among(sql`tl.category_id`, categories));
    found.push(
      categories.includes(NEEDS_CATEGORY) ? or(named, stillNeedsCategory(planId, otherAccount.onBudget)) : named,
    );
  }
  // Pending ones are found by an index of their own, across accounts, so the account is only checked (`+`).
  if (accounts && accounts.length > 0)
    found.push(among(status === "pending" ? sql`+${t.accountId}` : t.accountId, accounts));
  if (from) found.push(gte(t.date, from));
  if (to) found.push(lte(t.date, to));
  if (min !== undefined) found.push(sql`abs(${t.amount}) >= ${min}`);
  if (max !== undefined) found.push(sql`abs(${t.amount}) <= ${max}`);
  if (status === "pending") found.push(isPending);
  // Reconciled transactions are cleared too, as in an account's cleared balance.
  else if (status === "cleared") found.push(ne(t.cleared, "uncleared"));
  // Those few are found by an index of their own, rather than by reading the account.
  else if (status === "uncleared") found.push(eq(t.cleared, status), notReconciled);
  else if (status) found.push(eq(t.cleared, status));
  if (shared) {
    // Looked up by pair and tab, as in `unsettledIn` (`queries/owed.ts`), since those not settled are few. The cross
    // joins keep that order: otherwise SQLite reads every item ever shared.
    const items =
      shared === "to_share"
        ? sql`shared_items si on si.sharing_pair_id = p.id and si.tab_id is null`
        : sql`tabs tb on tb.sharing_pair_id = p.id and tb.status = ${shared === "on_tab" ? sql`'open'` : sql`'closed'`}
            cross join shared_items si on si.sharing_pair_id = p.id and si.tab_id = tb.id`;
    found.push(sql`${t.id} in (
      select tl.transaction_id from sharing_pairs p
        cross join ${items}
        cross join transaction_lines tl on tl.id = si.line_id
      where ${planId} in (p.plan_a_id, p.plan_b_id) and si.payer_plan_id = ${planId})`);
  }
  return found.filter((c) => c !== undefined);
}

/**
 * One page of approved transactions, newest first, for one account or all of them. The cursor is
 * "date|id" of the last transaction on the previous page. `through`, in the same form, is the last one
 * this page may reach: it reads one page again after a change, without running into the next. The first
 * page of a filtered register also says how many transactions match.
 */
export async function register(
  db: Db,
  planId: string,
  options: RegisterFilters & {
    accountId?: string | undefined;
    cursor?: string | undefined;
    through?: string | undefined;
    limit: number;
  },
) {
  const filters = filterConditions(planId, options);
  // Transactions to approve are listed above the register (`queries/approvals.ts`), not in it.
  // Categories and shared lines find few transactions, so those are read rather than the whole plan's.
  const few = (options.categories?.length ?? 0) > 0 || options.shared !== undefined;
  // An account's own transactions are read rather than the whole plan's by date until the page is full: a
  // quiet account would never fill it.
  const byAccount = options.accountId !== undefined || (options.accounts?.length ?? 0) > 0;
  // The few pending are in an index by plan, whichever accounts are asked for.
  const byPending = options.status === "pending" && !few;
  // The few not cleared are in an index by account, so across every account they're looked up through the plan's.
  const byEveryAccount = options.status === "uncleared" && !few && !byAccount;
  const counting = filters.length > 0 && !options.cursor;
  const matching: (SQL | undefined)[] = [
    !byPending && (few || byAccount || byEveryAccount)
      ? checked(s.transactions.planId, planId)
      : eq(s.transactions.planId, planId),
    isNull(s.transactions.deletedAt),
    eq(s.transactions.needsReview, false),
    ...filters,
  ];
  if (options.accountId)
    matching.push(
      few || byPending
        ? checked(s.transactions.accountId, options.accountId)
        : eq(s.transactions.accountId, options.accountId),
    );
  if (byEveryAccount)
    matching.push(
      inArray(
        s.transactions.accountId,
        db.select({ id: s.accounts.id }).from(s.accounts).where(eq(s.accounts.planId, planId)),
      ),
    );
  const conditions = [...matching];
  // Compared as pairs, which lets SQLite start at the cursor in the index. The same test written with OR
  // reads every newer transaction first.
  const position = sql`(${s.transactions.date}, ${s.transactions.id})`;
  const [cursorDate, cursorId] = options.cursor?.split("|") ?? [];
  if (cursorDate && cursorId) conditions.push(sql`${position} < (${cursorDate}, ${cursorId})`);
  const [throughDate, throughId] = options.through?.split("|") ?? [];
  if (throughDate && throughId) conditions.push(sql`${position} >= (${throughDate}, ${throughId})`);
  const limit = Math.min(options.limit, REGISTER_PAGE_LIMIT);
  const page = await db
    .select({
      // Counted as they're found, so a search reads the transactions once.
      total: counting ? sql<number>`count(*) over ()` : sql<null>`null`,
      id: s.transactions.id,
      accountId: s.transactions.accountId,
      date: s.transactions.date,
      amount: s.transactions.amount,
      payee: s.payees.name,
      memo: s.transactions.memo,
      status: s.transactions.status,
      cleared: s.transactions.cleared,
      needsReview: s.transactions.needsReview,
      source: s.transactions.source,
      transferAccountId: other.accountId,
      transferTransactionId: s.transactions.transferTransactionId,
      transferLines: transferLines(other.id),
    })
    .from(s.transactions)
    .leftJoin(other, eq(other.id, s.transactions.transferTransactionId))
    .leftJoin(otherAccount, eq(otherAccount.id, other.accountId))
    // Last, since no filter needs it: SQLite then looks up a payee only for the transactions that match.
    .leftJoin(s.payees, eq(s.payees.id, s.transactions.payeeId))
    .where(and(...conditions))
    .orderBy(desc(s.transactions.date), desc(s.transactions.id))
    .limit(limit + 1);
  const hasMore = page.length > limit;
  const transactions = page.slice(0, limit);
  const lines =
    transactions.length === 0
      ? []
      : await db
          .select({
            id: s.transactionLines.id,
            transactionId: s.transactionLines.transactionId,
            categoryId: s.transactionLines.categoryId,
            amount: s.transactionLines.amount,
            memo: s.transactionLines.memo,
            ...lineShared,
          })
          .from(s.transactionLines)
          .leftJoin(s.sharedItems, eq(s.sharedItems.lineId, s.transactionLines.id))
          .leftJoin(s.tabs, eq(s.tabs.id, s.sharedItems.tabId))
          .where(
            inArray(
              s.transactionLines.transactionId,
              transactions.map((t) => t.id),
            ),
          );
  const last = transactions.at(-1);
  return {
    transactions: transactions.map(({ total: _total, ...t }) => ({
      ...t,
      lines: lines.filter((l) => l.transactionId === t.id).map(withShared),
    })),
    nextCursor: hasMore && last ? `${last.date}|${last.id}` : null,
    /** How many match the filters; null without any, and on later pages. */
    total: counting ? (page[0]?.total ?? 0) : null,
  };
}

/**
 * What an everyday change set, such as one category's assigned amount in a month, so the list can fold a row of
 * changes to the same thing. Null for other changes, whose recipes may be long and aren't read.
 */
const activitySubject = sql<string | null>`CASE
  WHEN ${s.activityLog.action} = 'assign' THEN 'assign:' || coalesce(${s.activityLog.undo} ->> '$.changes[0].after.month', ${s.activityLog.undo} ->> '$.changes[0].before.month') || ':' || coalesce(${s.activityLog.undo} ->> '$.changes[0].after.categoryId', ${s.activityLog.undo} ->> '$.changes[0].before.categoryId')
  WHEN ${s.activityLog.action} = 'transaction.cleared' THEN 'cleared:' || (${s.activityLog.undo} ->> '$.changes[0].after.id')
  WHEN ${s.activityLog.action} IN ('shared.tick', 'shared.untick') AND json_array_length(${s.activityLog.undo}, '$.changes') = 1 THEN 'shared:' || coalesce(${s.activityLog.undo} ->> '$.changes[0].after.lineId', ${s.activityLog.undo} ->> '$.changes[0].before.lineId')
  WHEN ${s.activityLog.action} = 'month.notes' THEN 'notes:' || coalesce(${s.activityLog.undo} ->> '$.changes[0].after.month', ${s.activityLog.undo} ->> '$.changes[0].before.month')
END`;

/** The plan's activity, newest first, with whether each entry can still be undone. */
export async function activityList(
  db: Db,
  planId: string,
  userId: string,
  options: { before?: number; limit: number },
) {
  const undoneBy = alias(s.activityLog, "undone_by_entry");
  const conditions = [eq(s.activityLog.planId, planId)];
  if (options.before !== undefined) conditions.push(lt(s.activityLog.at, options.before));
  const entries = await db
    .select({
      id: s.activityLog.id,
      at: s.activityLog.at,
      action: s.activityLog.action,
      summary: s.activityLog.summary,
      undoable: s.activityLog.undoable,
      undoneBy: s.activityLog.undoneBy,
      undoneAt: undoneBy.at,
      actor: s.users.name,
      actorUserId: s.activityLog.actorUserId,
      subject: activitySubject,
    })
    .from(s.activityLog)
    .leftJoin(s.users, eq(s.users.id, s.activityLog.actorUserId))
    .leftJoin(undoneBy, eq(undoneBy.id, s.activityLog.undoneBy))
    .where(and(...conditions))
    .orderBy(desc(s.activityLog.at), desc(s.activityLog.id))
    .limit(Math.min(options.limit, 100));
  return entries.map(({ undoable, actorUserId, ...e }) => ({
    ...e,
    mine: actorUserId === userId,
    canUndo: undoable && e.undoneBy === null,
    undone: e.undoneBy !== null,
  }));
}
