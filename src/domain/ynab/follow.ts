/**
 * Updates a plan that follows YNAB (technical design §10.6): compares YNAB's plan, mapped as for an import,
 * with what Allot holds, and works out the requests that bring Allot up to date. Pure: the browser runs
 * it, because the Worker has 10 ms of CPU time a request on Cloudflare's free plan.
 *
 * YNAB is the main record while a plan follows it, but what someone changed in Allot is kept: such a row
 * is left alone and listed (`Kept`), and `take` says which of them to change to YNAB's version after all.
 * A transfer's two sides are kept or changed together.
 */
import { type EngineLine, isEmptyMonth, type PlanMonth, rebuild } from "../budget";
import { type Cents, cents } from "../money";
import { type Month, monthOf } from "../months";
import {
  type AllotCategory,
  type AllotLine,
  type AllotTransaction,
  assignedKey,
  type FollowState,
} from "./followState";
import type {
  ImportAccount,
  ImportAssignment,
  ImportCategory,
  ImportGroup,
  ImportMonthNote,
  ImportScheduled,
  ImportTransaction,
  MappedPlan,
} from "./map";

export interface UpdateTransaction extends Omit<ImportTransaction, "source"> {
  lines: (AllotLine & { month: Month })[];
}
export interface UpdatePayee {
  id: string;
  ynabId: string | null;
  name: string;
}

/** Rows added or changed, rows gone, and rows that match again after a change in Allot (`matching`). */
export interface UpdateRows {
  accounts: ImportAccount[];
  groups: ImportGroup[];
  categories: ImportCategory[];
  payees: UpdatePayee[];
  transactions: UpdateTransaction[];
  scheduled: ImportScheduled[];
  assignments: ImportAssignment[];
  monthNotes: ImportMonthNote[];
  removed: {
    groups: string[];
    categories: string[];
    transactions: string[];
    scheduled: string[];
    assignments: { month: Month; categoryId: string }[];
    monthNotes: Month[];
  };
  matching: {
    accounts: string[];
    groups: string[];
    categories: string[];
    payees: string[];
    transactions: string[];
    scheduled: string[];
    assignments: { month: Month; categoryId: string }[];
    monthNotes: Month[];
  };
}
export interface UpdateTotals {
  planMonths: PlanMonth[];
  categoryMonths: {
    month: Month;
    categoryId: string;
    assigned: Cents;
    activity: Cents;
    available: Cents;
    overspent: Cents;
  }[];
  removedCategoryMonths: { month: Month; categoryId: string }[];
  /** Set when months are stored after the last one needed: those go. */
  lastMonth?: Month;
}
/** One request. Each leaves the plan whole, with its totals right, so an update can stop between two. */
export interface UpdateStep extends UpdateRows {
  totals: UpdateTotals;
}

export type KeptReason =
  /** Changed in Allot, and YNAB has something else. */
  | "changed"
  | "deleted"
  /** Only in Allot. */
  | "added"
  | "removed_in_ynab"
  /** Shared and on a tab: it can't change until it's taken off. */
  | "on_tab";

export interface Kept {
  /** Names it in `take`. */
  key: string;
  kind: "account" | "category" | "transaction" | "scheduled" | "assigned" | "note";
  reason: KeptReason;
  /** The account, category or payee it's about. Empty when a transaction has no payee. */
  name: string;
  account: string | null;
  date: string | null;
  month: Month | null;
  /** Allot's and YNAB's amounts, for a transaction or assigned money. */
  ours: Cents | null;
  theirs: Cents | null;
  /** What differs, for something changed: "category", "memo". */
  fields: string[];
  canTake: boolean;
}

/** Something an update changed, other than a transaction. */
export interface PlanChange {
  kind: "account" | "group" | "category" | "payee" | "scheduled" | "assigned" | "note";
  what: "added" | "changed" | "removed";
  /** Empty for a month's note, and for a scheduled transaction with no payee. */
  name: string;
  /** Its name before, when that changed. */
  oldName: string | null;
  month: Month | null;
  /** Assigned money, before and after. */
  from: Cents | null;
  to: Cents | null;
  /** What else changed about it: "order", "amount". */
  fields: string[];
}

export interface UpdateCounts {
  added: number;
  changed: number;
  removed: number;
  /** Everything else that changed (`PlanChange`). */
  other: number;
}
export interface PlanUpdate {
  steps: UpdateStep[];
  kept: Kept[];
  counts: UpdateCounts;
  /** What `counts.other` counts. */
  changes: PlanChange[];
}

/** Transactions and assigned amounts in one request. */
export const UPDATE_STEP_ROWS = 300;

const emptyRows = (): UpdateRows => ({
  accounts: [],
  groups: [],
  categories: [],
  payees: [],
  transactions: [],
  scheduled: [],
  assignments: [],
  monthNotes: [],
  removed: { groups: [], categories: [], transactions: [], scheduled: [], assignments: [], monthNotes: [] },
  matching: {
    accounts: [],
    groups: [],
    categories: [],
    payees: [],
    transactions: [],
    scheduled: [],
    assignments: [],
    monthNotes: [],
  },
});

/** An imported ID's part that doesn't depend on the date (`ids.ts`): a transaction keeps its row when its date changes in YNAB. */
const lasting = (id: string) => id.slice(10);

const differing = <T extends object>(ours: T, theirs: T, fields: readonly (keyof T)[]) =>
  fields.filter((f) => ours[f] !== theirs[f]);

const linesText = (
  lines: readonly { categoryId: string | null; amount: number; memo: string | null }[],
  part: "categoryId" | "memo" | "amount" | "all",
) =>
  lines
    .map((l) => (part === "all" ? JSON.stringify([l.categoryId, l.amount, l.memo]) : String(l[part])))
    .sort()
    .join("\n");

/** `currentMonth` is the household's: the stored totals run to it, or to the last month with data. */
export function planUpdate(
  mapped: MappedPlan,
  state: FollowState,
  options: { currentMonth: Month; take?: ReadonlySet<string> },
): PlanUpdate {
  const take = options.take ?? new Set<string>();
  const kept: Kept[] = [];
  const rows = emptyRows();
  const counts: UpdateCounts = { added: 0, changed: 0, removed: 0, other: 0 };
  const keep = (k: Partial<Kept> & Pick<Kept, "key" | "kind" | "reason" | "name">) =>
    kept.push({ account: null, date: null, month: null, ours: null, theirs: null, fields: [], canTake: true, ...k });

  // ——— Accounts ———
  const mappedAccounts = new Set(mapped.accounts.map((a) => a.id));
  for (const theirs of mapped.accounts) {
    const ours = state.accounts.get(theirs.id);
    if (!ours) {
      rows.accounts.push(theirs);
      continue;
    }
    const fields = differing<ImportAccount>({ ...ours, ynabId: theirs.ynabId }, theirs, ["name", "closed", "sort"]);
    if (fields.length === 0) {
      if (ours.edited) rows.matching.accounts.push(ours.id);
    } else if (!ours.edited || take.has(`account:${ours.id}`)) {
      rows.accounts.push({ ...theirs, kind: ours.kind, onBudget: ours.onBudget });
    } else if (fields.some((f) => f !== "sort")) {
      keep({
        key: `account:${ours.id}`,
        kind: "account",
        reason: "changed",
        name: ours.name,
        fields: fields.filter((f) => f !== "sort").map((f) => (f === "closed" ? "open or closed" : f)),
      });
    }
  }
  for (const ours of state.accounts.values()) {
    if (mappedAccounts.has(ours.id)) continue;
    if (ours.ynabId === null)
      keep({ key: `account:${ours.id}`, kind: "account", reason: "added", name: ours.name, canTake: false });
    // Deleted in YNAB, with its transactions. Allot closes accounts rather than deleting them.
    else if (!ours.closed && !ours.edited)
      rows.accounts.push({
        id: ours.id,
        ynabId: ours.ynabId,
        name: ours.name,
        kind: ours.kind,
        onBudget: ours.onBudget,
        sort: ours.sort,
        closed: true,
      });
  }

  // ——— Groups and categories ———
  const mappedGroups = new Map(mapped.groups.map((g) => [g.id, g]));
  const groupRows = new Map<string, ImportGroup>();
  for (const theirs of mapped.groups) {
    const ours = state.groups.get(theirs.id);
    if (!ours) {
      groupRows.set(theirs.id, theirs);
      continue;
    }
    const same = !ours.deleted && differing<ImportGroup>(ours, theirs, ["name", "sort", "hidden"]).length === 0;
    if (same && ours.edited) rows.matching.groups.push(ours.id);
    else if (!same && !ours.edited) groupRows.set(theirs.id, theirs);
  }
  /** Categories deleted in Allot: what YNAB has in them comes in needing a category. */
  const gone = new Set<string>();
  /** Each category as it will be, for the ones that stay. */
  const liveCategories = new Map<string, Pick<AllotCategory, "id" | "name" | "groupId" | "role">>();
  const mappedCategories = new Set(mapped.categories.map((c) => c.id));
  for (const theirs of mapped.categories) {
    const ours = state.categories.get(theirs.id);
    const key = `category:${theirs.id}`;
    let live: Pick<AllotCategory, "id" | "name" | "groupId" | "role"> = theirs;
    const fields = ours ? differing<ImportCategory>(ours, theirs, ["name", "groupId", "hidden", "sort"]) : [];
    if (!ours) rows.categories.push(theirs);
    else if (!ours.deleted && fields.length === 0) {
      if (ours.edited) rows.matching.categories.push(ours.id);
    } else if (!ours.edited || take.has(key)) {
      rows.categories.push(theirs);
    } else {
      live = ours;
      if (ours.deleted) {
        gone.add(ours.id);
        keep({ key, kind: "category", reason: "deleted", name: ours.name });
        continue;
      }
      if (fields.some((f) => f !== "sort")) {
        keep({
          key,
          kind: "category",
          reason: "changed",
          name: ours.name,
          fields: fields
            .filter((f) => f !== "sort")
            .map((f) => (f === "groupId" ? "group" : f === "hidden" ? "hidden or shown" : f)),
        });
      }
    }
    liveCategories.set(theirs.id, live);
  }
  for (const c of state.categories.values()) {
    if (!mappedCategories.has(c.id) && !c.deleted) liveCategories.set(c.id, c);
    if (!mappedCategories.has(c.id) && !c.deleted && c.ynabId === null && c.role === "spending")
      keep({ key: `category:${c.id}`, kind: "category", reason: "added", name: c.name, canTake: false });
  }
  const categoryOf = (id: string | null) => (id !== null && gone.has(id) ? null : id);
  const accountName = (id: string) =>
    rows.accounts.find((a) => a.id === id)?.name ?? state.accounts.get(id)?.name ?? "";

  // ——— Payees: names are unique in a plan ———
  const payeeId = new Map<string, string>();
  const finalNames = new Map<string, string>();
  const wanted = new Map(mapped.payees.map((p) => [p.id, p.name]));
  for (const p of state.payees.values()) {
    const name = p.edited ? p.name : (wanted.get(p.id) ?? p.name);
    // A name someone gave in Allot, or one that isn't changing, wins over a rename to it.
    if (name === p.name) finalNames.set(name, p.id);
  }
  for (const theirs of mapped.payees) {
    const ours = state.payees.get(theirs.id);
    if (ours && (ours.name === theirs.name || ours.edited)) {
      payeeId.set(theirs.id, ours.id);
      if (ours.edited && ours.name === theirs.name) rows.matching.payees.push(ours.id);
      continue;
    }
    const taken = finalNames.get(theirs.name);
    if (taken !== undefined) {
      payeeId.set(theirs.id, taken);
      continue;
    }
    finalNames.set(theirs.name, theirs.id);
    payeeId.set(theirs.id, theirs.id);
    rows.payees.push({ id: theirs.id, ynabId: theirs.ynabId, name: theirs.name });
  }
  // One that was to be renamed, but whose new name was taken, keeps its old one: nobody else may have it.
  const heldNames = new Map([...state.payees.values()].map((p) => [p.name, p.id]));
  // Keeping one can leave another's new name taken in turn, so this goes on until nothing is.
  for (let before = -1; before !== rows.payees.length;) {
    before = rows.payees.length;
    const renamed = new Set(rows.payees.map((p) => p.id));
    rows.payees = rows.payees.filter((p) => {
      const holder = heldNames.get(p.name);
      if (holder === undefined || holder === p.id || renamed.has(holder)) return true;
      payeeId.set(p.id, holder);
      return false;
    });
  }
  const names = new Map([
    ...[...state.payees.values()].map((p) => [p.id, p.name] as const),
    ...rows.payees.map((p) => [p.id, p.name] as const),
  ]);
  const payeeOf = (id: string | null) => (id === null ? null : (payeeId.get(id) ?? null));

  // ——— Transactions, with a transfer's two sides together ———
  const ourId = new Map<string, string>();
  for (const id of state.transactions.keys()) ourId.set(lasting(id), id);
  const idOf = (id: string) => ourId.get(lasting(id)) ?? id;
  const mappedLines = new Map<string, MappedPlan["lines"]>();
  for (const l of mapped.lines) {
    const list = mappedLines.get(l.transactionId);
    if (list) list.push(l);
    else mappedLines.set(l.transactionId, [l]);
  }
  const theirTransactions = new Map<string, UpdateTransaction>();
  for (const { source: _source, ...t } of mapped.transactions) {
    const id = idOf(t.id);
    const ourLines = new Map((state.transactions.get(id)?.lines ?? []).map((l) => [lasting(l.id), l.id]));
    theirTransactions.set(id, {
      ...t,
      id,
      payeeId: payeeOf(t.payeeId),
      transferTransactionId: t.transferTransactionId ? idOf(t.transferTransactionId) : null,
      lines: (mappedLines.get(t.id) ?? []).map((l) => ({
        id: ourLines.get(lasting(l.id)) ?? l.id,
        categoryId: categoryOf(l.categoryId),
        amount: l.amount,
        memo: l.memo,
        month: l.month,
      })),
    });
  }
  const partner = new Map<string, string[]>();
  const link = (a: string, b: string | null) => {
    if (b === null) return;
    partner.set(a, [...(partner.get(a) ?? []), b]);
    partner.set(b, [...(partner.get(b) ?? []), a]);
  };
  for (const t of theirTransactions.values()) link(t.id, t.transferTransactionId);
  for (const t of state.transactions.values()) link(t.id, t.transferTransactionId);

  /** Units that go in one request together. */
  const units: { transactions: UpdateTransaction[]; removed: string[] }[] = [];
  const visited = new Set<string>();
  for (const start of [...theirTransactions.keys(), ...state.transactions.keys()]) {
    if (visited.has(start)) continue;
    const members: string[] = [];
    const queue = [start];
    visited.add(start);
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      members.push(id);
      for (const next of partner.get(id) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    const unit = { transactions: [] as UpdateTransaction[], removed: [] as string[] };
    const fields = new Set<string>();
    for (const id of members) {
      const ours = state.transactions.get(id);
      const theirs = theirTransactions.get(id);
      if (!theirs) {
        if (ours && !ours.deleted) unit.removed.push(id);
        continue;
      }
      const found = ours && !ours.deleted ? transactionFields(ours, theirs) : ["all"];
      if (found.length > 0) unit.transactions.push(theirs);
      for (const f of found) fields.add(f);
    }
    const mine = members.flatMap((id) => state.transactions.get(id) ?? []);
    if (unit.transactions.length + unit.removed.length === 0) {
      rows.matching.transactions.push(...mine.filter((t) => t.edited && !t.deleted).map((t) => t.id));
      continue;
    }
    const onTab = mine.some((t) => t.onTab);
    const key = `transaction:${[...members].sort()[0]}`;
    if (onTab || (mine.some((t) => t.edited) && !take.has(key))) {
      const ours = mine.find((t) => !t.deleted) ?? mine[0]!;
      const theirs = theirTransactions.get(ours.id);
      const reason: KeptReason = onTab
        ? "on_tab"
        : mine.every((t) => t.deleted)
          ? "deleted"
          : members.some((id) => theirTransactions.has(id))
            ? "changed"
            : mine.every((t) => t.source === "ynab")
              ? "removed_in_ynab"
              : "added";
      const otherSide = ours.transferTransactionId ? state.transactions.get(ours.transferTransactionId) : undefined;
      keep({
        key,
        kind: "transaction",
        reason,
        name: otherSide
          ? `Transfer with ${accountName(otherSide.accountId)}`
          : (names.get(ours.payeeId ?? "") ?? ours.memo ?? ""),
        account: accountName(ours.accountId),
        date: ours.date,
        ours: ours.deleted ? null : ours.amount,
        theirs: theirs?.amount ?? null,
        fields: reason === "changed" ? [...fields].filter((f) => f !== "all") : [],
        canTake: !onTab,
      });
      continue;
    }
    for (const t of unit.transactions) {
      const ours = state.transactions.get(t.id);
      if (ours && !ours.deleted) counts.changed++;
      else counts.added++;
    }
    counts.removed += unit.removed.length;
    units.push(unit);
  }

  // ——— Scheduled transactions ———
  const mappedScheduled = new Set(mapped.scheduled.map((t) => t.id));
  for (const t of mapped.scheduled) {
    const theirs: ImportScheduled = {
      ...t,
      payeeId: payeeOf(t.payeeId),
      lines: t.lines.map((l) => ({ ...l, categoryId: categoryOf(l.categoryId) })),
    };
    const ours = state.scheduled.get(t.id);
    const key = `scheduled:${t.id}`;
    const fields = ours ? scheduledFields(ours, theirs) : [];
    if (ours && !ours.deleted && fields.length === 0) {
      if (ours.edited) rows.matching.scheduled.push(ours.id);
    } else if (!ours?.edited || take.has(key)) {
      rows.scheduled.push(theirs);
    } else {
      keep({
        key,
        kind: "scheduled",
        reason: ours.deleted ? "deleted" : "changed",
        name: names.get(ours.payeeId ?? "") ?? ours.memo ?? "",
        account: accountName(ours.accountId),
        date: ours.nextDate,
        ours: ours.deleted ? null : ours.amount,
        theirs: theirs.amount,
        fields: ours.deleted ? [] : [...new Set(fields)],
      });
    }
  }
  for (const ours of state.scheduled.values()) {
    if (mappedScheduled.has(ours.id) || ours.deleted) continue;
    const key = `scheduled:${ours.id}`;
    if (!ours.edited || take.has(key)) rows.removed.scheduled.push(ours.id);
    else
      keep({
        key,
        kind: "scheduled",
        reason: ours.ynabId === null ? "added" : "removed_in_ynab",
        name: names.get(ours.payeeId ?? "") ?? ours.memo ?? "",
        account: accountName(ours.accountId),
        date: ours.nextDate,
        ours: ours.amount,
      });
  }

  // ——— Assigned amounts ———
  const assigned: { set: ImportAssignment | null; remove: { month: Month; categoryId: string } | null }[] = [];
  const theirAssigned = new Map(
    mapped.assignments.filter((a) => !gone.has(a.categoryId)).map((a) => [assignedKey(a.month, a.categoryId), a]),
  );
  for (const key of new Set([...theirAssigned.keys(), ...state.assignments.keys()])) {
    const ours = state.assignments.get(key);
    const theirs = theirAssigned.get(key);
    const row = (theirs ?? ours)!;
    const at = { month: row.month, categoryId: row.categoryId };
    // One made in Allot has assigned amounts of its own.
    if (!theirs && !mappedCategories.has(at.categoryId) && state.categories.get(at.categoryId)?.ynabId === null)
      continue;
    if (ours && theirs && ours.amount === theirs.amount) {
      if (ours.edited) rows.matching.assignments.push(at);
      continue;
    }
    const changedHere = ours ? ours.edited : state.assignedBefore.has(key);
    if (changedHere && !take.has(`assigned:${key}`)) {
      keep({
        key: `assigned:${key}`,
        kind: "assigned",
        reason: "changed",
        name: liveCategories.get(at.categoryId)?.name ?? state.categories.get(at.categoryId)?.name ?? "",
        month: at.month,
        ours: ours?.amount ?? cents(0),
        theirs: theirs?.amount ?? cents(0),
      });
    } else {
      assigned.push(theirs ? { set: theirs, remove: null } : { set: null, remove: at });
    }
  }

  // ——— Month notes ———
  const theirNotes = new Map(mapped.monthNotes.map((n) => [n.month, n.notes]));
  for (const month of new Set([...theirNotes.keys(), ...state.monthNotes.keys()])) {
    const ours = state.monthNotes.get(month);
    const theirs = theirNotes.get(month);
    if (ours?.notes === theirs) {
      if (ours?.edited) rows.matching.monthNotes.push(month);
    } else if (ours?.edited && !take.has(`note:${month}`)) {
      // A note only Allot has is no difference from YNAB worth listing.
      if (theirs !== undefined) keep({ key: `note:${month}`, kind: "note", reason: "changed", name: "", month });
    } else if (theirs !== undefined) rows.monthNotes.push({ month, notes: theirs });
    else rows.removed.monthNotes.push(month);
  }

  // ——— Categories and groups YNAB no longer has, once nothing kept is in them ———
  const updatedIds = new Set(units.flatMap((u) => [...u.transactions.map((t) => t.id), ...u.removed]));
  const inUse = new Set<string | null>();
  for (const t of state.transactions.values())
    if (!t.deleted && !updatedIds.has(t.id)) for (const l of t.lines) inUse.add(l.categoryId);
  for (const u of units) for (const t of u.transactions) for (const l of t.lines) inUse.add(l.categoryId);
  const removedAssigned = new Set(
    assigned.flatMap((a) => (a.remove ? [assignedKey(a.remove.month, a.remove.categoryId)] : [])),
  );
  for (const [key, a] of state.assignments) if (!removedAssigned.has(key)) inUse.add(a.categoryId);
  const goneScheduled = new Set([...rows.removed.scheduled, ...rows.scheduled.map((t) => t.id)]);
  for (const t of state.scheduled.values())
    if (!t.deleted && !goneScheduled.has(t.id)) for (const l of t.lines) inUse.add(l.categoryId);
  const removedCategories: string[] = [];
  for (const c of state.categories.values()) {
    if (mappedCategories.has(c.id) || c.deleted || c.role === "income" || c.ynabId === null || inUse.has(c.id))
      continue;
    if (c.edited && !take.has(`category:${c.id}`)) {
      keep({ key: `category:${c.id}`, kind: "category", reason: "removed_in_ynab", name: c.name });
      continue;
    }
    removedCategories.push(c.id);
    liveCategories.delete(c.id);
  }
  const groupsInUse = new Set([...liveCategories.values()].map((c) => c.groupId));
  for (const id of groupsInUse) {
    // A category came back, or arrived, in a group deleted in Allot: the group comes back with it.
    const theirs = mappedGroups.get(id);
    if (theirs && state.groups.get(id)?.deleted) groupRows.set(id, theirs);
  }
  rows.groups.push(...groupRows.values());
  const removedGroups = [...state.groups.values()]
    .filter((g) => !mappedGroups.has(g.id) && !g.deleted && !g.edited && g.system === null && !groupsInUse.has(g.id))
    .map((g) => g.id);

  // ——— What changed, apart from transactions ———
  const changes: PlanChange[] = [];
  /** `before` is what Allot had, or nothing when it's new or comes back. */
  const changed = (kind: PlanChange["kind"], name: string, before: { name: string } | undefined, fields: string[]) =>
    changes.push({
      kind,
      what: before ? "changed" : "added",
      name,
      oldName: before && before.name !== name ? before.name : null,
      month: null,
      from: null,
      to: null,
      fields: [...new Set(fields)].filter((f) => f !== "name"),
    });
  const removed = (kind: PlanChange["kind"], name: string, month: Month | null = null) =>
    changes.push({ kind, what: "removed", name, oldName: null, month, from: null, to: null, fields: [] });
  const present = <T extends { deleted: boolean }>(row: T | undefined) => (row?.deleted ? undefined : row);
  for (const a of rows.accounts) {
    const ours = state.accounts.get(a.id);
    const fields = ours ? differing<ImportAccount>({ ...ours, ynabId: a.ynabId }, a, ["name", "closed", "sort"]) : [];
    changed(
      "account",
      a.name,
      ours,
      fields.map((f) => (f === "closed" ? (a.closed ? "closed" : "opened again") : (FIELD_NAMES[f] ?? f))),
    );
  }
  for (const g of rows.groups) {
    const ours = present(state.groups.get(g.id));
    const fields = ours ? differing<ImportGroup>(ours, g, ["name", "sort", "hidden"]) : [];
    changed(
      "group",
      g.name,
      ours,
      fields.map((f) => FIELD_NAMES[f] ?? f),
    );
  }
  for (const c of rows.categories) {
    const ours = present(state.categories.get(c.id));
    const fields = ours ? differing<ImportCategory>(ours, c, ["name", "groupId", "hidden", "sort"]) : [];
    changed(
      "category",
      c.name,
      ours,
      fields.map((f) => FIELD_NAMES[f] ?? f),
    );
  }
  for (const id of removedCategories) removed("category", state.categories.get(id)!.name);
  for (const id of removedGroups) removed("group", state.groups.get(id)!.name);
  for (const p of rows.payees) changed("payee", p.name, state.payees.get(p.id), []);
  const scheduledName = (t: Pick<ImportScheduled, "payeeId" | "memo" | "transferAccountId">) =>
    t.transferAccountId !== null
      ? `Transfer with ${accountName(t.transferAccountId)}`
      : (names.get(t.payeeId ?? "") ?? t.memo ?? "");
  for (const t of rows.scheduled) {
    const ours = present(state.scheduled.get(t.id));
    const name = scheduledName(t);
    changed("scheduled", name, ours && { name }, ours ? scheduledFields(ours, t) : []);
  }
  for (const id of rows.removed.scheduled) removed("scheduled", scheduledName(state.scheduled.get(id)!));
  for (const a of assigned) {
    const at = (a.set ?? a.remove)!;
    changes.push({
      kind: "assigned",
      what: "changed",
      name: liveCategories.get(at.categoryId)?.name ?? state.categories.get(at.categoryId)?.name ?? "",
      oldName: null,
      month: at.month,
      from: state.assignments.get(assignedKey(at.month, at.categoryId))?.amount ?? cents(0),
      to: a.set?.amount ?? cents(0),
      fields: [],
    });
  }
  for (const { month } of rows.monthNotes)
    changes.push({
      kind: "note",
      what: state.monthNotes.has(month) ? "changed" : "added",
      name: "",
      oldName: null,
      month,
      from: null,
      to: null,
      fields: [],
    });
  for (const month of rows.removed.monthNotes) removed("note", "", month);
  counts.other = changes.length;

  // ——— Requests ———
  const steps: UpdateRows[] = [rows];
  let size = 0;
  const roomFor = (n: number) => {
    if (size > 0 && size + n > UPDATE_STEP_ROWS) {
      steps.push(emptyRows());
      size = 0;
    }
    size += n;
    return steps.at(-1)!;
  };
  for (const unit of units) {
    const step = roomFor(unit.transactions.length + unit.removed.length);
    step.transactions.push(...unit.transactions);
    step.removed.transactions.push(...unit.removed);
  }
  for (const a of assigned) {
    const step = roomFor(1);
    if (a.set) step.assignments.push(a.set);
    if (a.remove) step.removed.assignments.push(a.remove);
  }
  steps.at(-1)!.removed.categories.push(...removedCategories);
  steps.at(-1)!.removed.groups.push(...removedGroups);

  return { steps: withTotals(steps, state, options.currentMonth), kept, counts, changes };
}

const TRANSACTION_FIELDS: Partial<Record<keyof UpdateTransaction, string>> = {
  accountId: "account",
  payeeId: "payee",
  payeeRaw: "payee",
  needsReview: "approved or not",
  transferTransactionId: "transfer",
};
const FIELD_NAMES: Record<string, string> = { sort: "order", groupId: "group", hidden: "hidden or shown" };
const SCHEDULED_FIELDS: Record<string, string> = {
  accountId: "account",
  transferAccountId: "transfer",
  frequency: "how often",
  firstDate: "date",
  nextDate: "date",
  payeeId: "payee",
};

function lineFields(ours: readonly AllotLine[], theirs: readonly AllotLine[]): string[] {
  if (linesText(ours, "all") === linesText(theirs, "all")) return [];
  const found = [
    ...(linesText(ours, "categoryId") !== linesText(theirs, "categoryId") ? ["category"] : []),
    ...(linesText(ours, "memo") !== linesText(theirs, "memo") ? ["memo"] : []),
    ...(linesText(ours, "amount") !== linesText(theirs, "amount") ? ["amount"] : []),
  ];
  return found.length > 0 ? found : ["split"];
}

const scheduledFields = (ours: Omit<ImportScheduled, "ynabId">, theirs: Omit<ImportScheduled, "ynabId">): string[] => [
  ...differing(ours, theirs, [
    "accountId",
    "transferAccountId",
    "frequency",
    "firstDate",
    "nextDate",
    "amount",
    "payeeId",
    "memo",
  ]).map((f) => SCHEDULED_FIELDS[f] ?? f),
  ...lineFields(ours.lines, theirs.lines),
];

function transactionFields(ours: AllotTransaction, theirs: UpdateTransaction): string[] {
  const fields = differing<Omit<UpdateTransaction, "lines">>(ours, theirs, [
    "accountId",
    "date",
    "amount",
    "payeeId",
    "payeeRaw",
    "memo",
    "cleared",
    "needsReview",
    "transferTransactionId",
  ]);
  return [...new Set([...fields.map((f) => TRANSACTION_FIELDS[f] ?? f), ...lineFields(ours.lines, theirs.lines)])];
}

/** Each request with the monthly totals that will differ once it's stored. */
function withTotals(steps: UpdateRows[], state: FollowState, currentMonth: Month): UpdateStep[] {
  const accounts = new Map([...state.accounts.values()].map((a) => [a.id, a.onBudget]));
  const categories = new Map([...state.categories.values()].map((c) => [c.id, c.role]));
  type Counted = Pick<UpdateTransaction, "id" | "accountId" | "date" | "transferTransactionId"> & {
    lines: AllotLine[];
  };
  const transactions = new Map<string, Counted>(
    [...state.transactions.values()].filter((t) => !t.deleted).map((t) => [t.id, t]),
  );
  /** Worked out for each step, as a transfer's other side can come in the same one. */
  const linesOf = (t: Counted): EngineLine[] => {
    const other = t.transferTransactionId === null ? undefined : transactions.get(t.transferTransactionId);
    const betweenBudgetAccounts =
      other !== undefined && Boolean(accounts.get(t.accountId)) && Boolean(accounts.get(other.accountId));
    return t.lines.map((l) => ({
      transactionId: t.id,
      accountId: t.accountId,
      categoryId: l.categoryId,
      month: monthOf(t.date),
      amount: l.amount,
      betweenBudgetAccounts,
    }));
  };
  const assignments = new Map(
    [...state.assignments].map(([key, a]) => [key, { month: a.month, categoryId: a.categoryId, amount: a.amount }]),
  );
  const planMonths = new Map(state.planMonths);
  const categoryMonths = new Map(state.categoryMonths);
  const [firstStored] = [...planMonths.keys()].sort();

  return steps.map((step) => {
    for (const a of step.accounts) accounts.set(a.id, a.onBudget);
    for (const c of step.categories) categories.set(c.id, c.role);
    for (const t of step.transactions) transactions.set(t.id, t);
    for (const id of step.removed.transactions) transactions.delete(id);
    for (const a of step.assignments) assignments.set(assignedKey(a.month, a.categoryId), a);
    for (const a of step.removed.assignments) assignments.delete(assignedKey(a.month, a.categoryId));

    const totals: UpdateTotals = { planMonths: [], categoryMonths: [], removedCategoryMonths: [] };
    const moves =
      step.accounts.length +
        step.categories.length +
        step.transactions.length +
        step.assignments.length +
        step.removed.transactions.length +
        step.removed.assignments.length >
      0;
    if (!moves) return { ...step, totals };
    const next = rebuild(
      {
        accounts: [...accounts].map(([id, onBudget]) => ({ id, onBudget })),
        categories: [...categories].map(([id, role]) => ({ id, role })),
        lines: [...transactions.values()].flatMap(linesOf),
        assignments: [...assignments.values()],
      },
      currentMonth,
      firstStored,
    );
    const lastMonth = next.planMonths.at(-1)!.month;
    for (const month of planMonths.keys()) {
      if (month <= lastMonth) continue;
      totals.lastMonth = lastMonth;
      planMonths.delete(month);
    }
    if (totals.lastMonth)
      for (const [key, row] of categoryMonths) if (row.month > lastMonth) categoryMonths.delete(key);
    for (const row of next.planMonths) {
      const before = planMonths.get(row.month);
      if (
        before &&
        differing(before, row, [
          "income",
          "uncategorised",
          "uncategorisedAvailable",
          "uncategorisedCount",
          "assigned",
          "overspentIn",
          "fundsToDate",
        ]).length === 0
      )
        continue;
      totals.planMonths.push(row);
      planMonths.set(row.month, row);
    }
    for (const row of next.categoryMonths) {
      const key = assignedKey(row.month, row.categoryId);
      const before = categoryMonths.get(key);
      if (isEmptyMonth(row)) {
        if (!before) continue;
        totals.removedCategoryMonths.push({ month: row.month, categoryId: row.categoryId });
        categoryMonths.delete(key);
      } else if (!before || differing(before, row, ["assigned", "activity", "available", "overspent"]).length > 0) {
        totals.categoryMonths.push(row);
        categoryMonths.set(key, row);
      }
    }
    return { ...step, totals };
  });
}
