/**
 * Deciding what a page of bank data does to an account (technical design §9.2). Pure: the service reads
 * the rows this needs, calls `planPage`, turns the actions into row changes, and writes them with the
 * new cursor in one batch.
 *
 * For each added transaction, in order:
 * 1. skip it if its bank account feeds no Allot account, or it's dated before the account's start (the
 *    later of where banks take over from YNAB and the day its source became active);
 * 2. skip it if this source already sent it (deleted rows count, so deleting one keeps it away);
 * 3. pending → posted: update the pending transaction in place, keeping what the person set;
 * 4. match a transaction a person entered (manual or settlement, not yet matched) in the same account:
 *    same amount, date within 4 days, a similar payee first, then the closest date. One the person named
 *    something else isn't matched but offered while approving;
 * 5. match one from YNAB the same way, if the descriptions are alike. In the first 14 days
 *    after the start, when another bank fed the account before, match that one's as well. Ones that aren't alike are offered while approving (`sameTransactions`);
 * 6. otherwise insert it, waiting to be approved.
 *
 * Modified transactions change date, amount and description; removed ones are deleted if the bank
 * created them, and otherwise kept, unlinked and flagged. The bank is the source of truth, so
 * all of this applies to reconciled transactions too.
 */
import { addDays, daysBetween } from "../dates";
import { type BankTxn, DERIVED_ID_PREFIX } from "./types";

/** How far apart a bank transaction and the one it matches may be dated (§9.2). */
export const MATCH_DAYS = 4;
/** How far before YNAB's last update banks start, since YNAB may not have had everything yet (§9.7). */
export const LOOK_BACK_DAYS = 14;
/** How long after a source starts the previous source's transactions are matched (§9.1). */
export const OVERLAP_DAYS = 14;

export type IdentifiedTxn = BankTxn & { providerTxnId: string };

/** One bank account feeding one Allot account (an active `account_sources` row). */
export interface Feed {
  providerAccountId: string;
  connectionAccountId: string;
  accountId: string;
  /** The first date taken: the later of where banks take over from YNAB and the source's `active_from`. */
  startDate: string;
  /** Whether the account had a source before this one (a YNAB import or another bank source). */
  hasPreviousSource: boolean;
  /**
   * A file import (product plan §5.6). It runs beside any bank link, so a transaction that's already in
   * the account from another source, or from an earlier file (`mayRepeat`), counts as a duplicate at any
   * date, not only after a switch.
   */
  file?: boolean;
  /** Rows a person looked at and wants from the file, though they're like ones already here. */
  anyway?: boolean;
}

/** What the pipeline needs to know about a transaction already in Allot. */
export interface ExistingTxn {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  status: "pending" | "posted";
  cleared: "uncleared" | "cleared" | "reconciled";
  source: "manual" | "bank" | "file" | "ynab" | "settlement" | "adjustment";
  externalId: string | null;
  /** The bank account it's linked to; null if no bank source has matched it. */
  connectionAccountId: string | null;
  /** The payee's name, or the bank's text: compared with a bank description in the overlap. */
  description: string | null;
  /** The bank's own text, when YNAB or an earlier source had it. */
  bankText?: string | null;
  payeeId?: string | null;
  /** Entered by a schedule: it was expected, so its name needn't be like the bank's. */
  scheduled?: boolean;
  isTransfer: boolean;
  deleted: boolean;
}

export type SkipReason = "no_account" | "before_start" | "duplicate";

export type PageAction =
  /** `sameAs`: a file's row left out because it's like this transaction from another day, which may be wrong. */
  | { kind: "skip"; reason: SkipReason; txn: IdentifiedTxn; sameAs?: string }
  | { kind: "insert"; feed: Feed; txn: IdentifiedTxn }
  /** Step 3: the pending transaction `existingId` has posted as `txn`. */
  | { kind: "post_pending"; existingId: string; feed: Feed; txn: IdentifiedTxn }
  /** Steps 4 and 5: `existingId` is this bank transaction; the bank's data fills it in. */
  | { kind: "match"; existingId: string; feed: Feed; txn: IdentifiedTxn; previousSource: boolean }
  | { kind: "modify"; existingId: string; txn: IdentifiedTxn }
  /** The bank removed a transaction it created: soft-delete it. */
  | { kind: "remove"; existingId: string; wasPending: boolean }
  /** The bank removed a transaction it matched (or a transfer's side): keep it, unlinked, to review. */
  | { kind: "unmatch"; existingId: string }
  /** A posted transaction missing from a push batch that covers its date: flag it, never remove it. */
  | { kind: "flag"; existingId: string }
  /** A change or removal for a transaction Allot doesn't have (before the start, or never sent). */
  | { kind: "ignore"; providerTxnId: string };

export interface PageInput {
  feeds: readonly Feed[];
  added: readonly IdentifiedTxn[];
  modified?: readonly IdentifiedTxn[];
  removed?: readonly { providerTxnId: string }[];
  /**
   * Transactions in the fed accounts that any step could touch: this source's rows with the page's IDs
   * (deleted ones too), and rows dated within `MATCH_DAYS` of the page's added transactions.
   */
  existing: readonly ExistingTxn[];
  /** The payee someone gave each added transaction's bank name, by its bank ID. An entry with that payee is alike, whatever the bank's text. */
  givenPayees?: ReadonlyMap<string, string>;
}

/** Lowercase words of three or more letters or digits, without the ones every bank adds. */
function words(text: string): Set<string> {
  const noise = new Set([
    "the",
    "and",
    "pos",
    "purchase",
    "payment",
    "interac",
    "debit",
    "credit",
    "card",
    "www",
    "com",
    "inc",
    "ltd",
  ]);
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !noise.has(w) && !/^\d+$/.test(w)),
  );
}

/**
 * Whether a bank description and an earlier source's payee look like the same merchant: a shared word,
 * or one inside the other with spaces taken out ("TIMHORTONS" and "Tim Hortons"). Missing text on
 * either side counts as alike, since the amount and date already agree.
 */
export function similarDescriptions(a: string | null, b: string | null): boolean {
  if (!a?.trim() || !b?.trim()) return true;
  const wa = words(a);
  const wb = words(b);
  if (wa.size === 0 || wb.size === 0) return true;
  for (const w of wa) if (wb.has(w)) return true;
  const ca = [...wa].join("");
  const cb = [...wb].join("");
  return ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca));
}

/** Whether a bank transaction looks like one already in Allot: by its payee or the bank text it came with. A transfer has neither. */
function alike(txn: IdentifiedTxn, e: ExistingTxn): boolean {
  if (e.isTransfer) return true;
  const theirs = [e.description, e.bankText].filter((t) => t?.trim());
  if (theirs.length === 0) return true;
  return [txn.description, txn.merchantName].some(
    (text, i) => (i === 0 || text?.trim()) && theirs.some((t) => similarDescriptions(text ?? null, t ?? null)),
  );
}

/**
 * Whether a file's row could be `e`, which came from another source or an earlier file. Two IDs the bank
 * gave are two transactions. A derived ID changes with the bank's text or the kind of file, so there the
 * same day decides: the same amount at the same shop on another day is another purchase, like a daily fare.
 */
function mayRepeat(feed: Feed, txn: IdentifiedTxn, e: ExistingTxn): boolean {
  if (e.connectionAccountId !== feed.connectionAccountId || !e.externalId) return true;
  const derived = (id: string) => id.startsWith(DERIVED_ID_PREFIX);
  return (derived(txn.providerTxnId) || derived(e.externalId)) && e.date === txn.date;
}

/**
 * The transaction a person entered that each of the page's is (step 4), by the bank's transaction. The
 * whole page is matched at once, a similar payee first, then the closest dates: otherwise the first of two
 * for the same amount would take the entry meant for the second. An entry named something else, such as
 * "Lunch" where the bank writes the restaurant, may be another purchase whose own transaction hasn't come
 * yet, so it's left for the person to say (`sameTransactions`). A settlement or a schedule was expected at
 * this amount and date, and its name is often nothing like the bank's, so those match last instead.
 */
function matchEntered(
  candidates: readonly { txn: IdentifiedTxn; accountId: string }[],
  existing: readonly ExistingTxn[],
  givenPayees: ReadonlyMap<string, string> | undefined,
): Map<IdentifiedTxn, ExistingTxn> {
  const key = (accountId: string, amount: number) => `${accountId}|${amount}`;
  const entered = new Map<string, ExistingTxn[]>();
  for (const e of existing) {
    if (e.deleted || e.connectionAccountId !== null || (e.source !== "manual" && e.source !== "settlement")) continue;
    const at = key(e.accountId, e.amount);
    entered.set(at, [...(entered.get(at) ?? []), e]);
  }
  const options = candidates.flatMap(({ txn, accountId }, order) =>
    (entered.get(key(accountId, txn.amount)) ?? []).flatMap((e) => {
      const gap = Math.abs(daysBetween(e.date, txn.date));
      if (gap > MATCH_DAYS) return [];
      // An entry with no payee, or a transfer, says nothing either way.
      const named = !e.isTransfer && !!e.description?.trim();
      const like = alike(txn, e) || (!!e.payeeId && givenPayees?.get(txn.providerTxnId) === e.payeeId);
      if (!like && e.source !== "settlement" && !e.scheduled) return [];
      return [{ txn, e, order, gap, rank: !like ? 2 : named ? 0 : 1 }];
    }),
  );
  options.sort((a, b) => a.rank - b.rank || a.gap - b.gap || a.order - b.order || (a.e.id < b.e.id ? -1 : 1));
  const matches = new Map<IdentifiedTxn, ExistingTxn>();
  const used = new Set<string>();
  for (const { txn, e } of options) {
    if (matches.has(txn) || used.has(e.id)) continue;
    matches.set(txn, e);
    used.add(e.id);
  }
  return matches;
}

export interface SameCandidate {
  id: string;
  accountId: string;
  date: string;
  amount: number;
}

/**
 * For bank transactions waiting to be approved, the one already in the same account that each may be: the
 * same amount within `MATCH_DAYS`, whatever it's called. Each is offered once, the closest dates first.
 */
export function sameTransactions(
  waiting: readonly SameCandidate[],
  unmatched: readonly SameCandidate[],
): Map<string, string> {
  const options = waiting.flatMap((w) =>
    unmatched
      .filter((u) => u.accountId === w.accountId && u.amount === w.amount)
      .map((u) => ({ w: w.id, u: u.id, gap: Math.abs(daysBetween(u.date, w.date)) }))
      .filter((o) => o.gap <= MATCH_DAYS),
  );
  options.sort((a, b) => a.gap - b.gap || a.w.localeCompare(b.w) || a.u.localeCompare(b.u));
  const same = new Map<string, string>();
  const used = new Set<string>();
  for (const { w, u } of options) {
    if (same.has(w) || used.has(u)) continue;
    same.set(w, u);
    used.add(u);
  }
  return same;
}

export function planPage(input: PageInput): PageAction[] {
  const feedsByProvider = new Map(input.feeds.map((f) => [f.providerAccountId, f]));
  const sourceIds = new Set(input.feeds.map((f) => f.connectionAccountId));
  /** This source's rows by bank account and ID. */
  const bySourceId = new Map<string, ExistingTxn>();
  for (const e of input.existing) {
    if (e.connectionAccountId && e.externalId && sourceIds.has(e.connectionAccountId)) {
      bySourceId.set(`${e.connectionAccountId}|${e.externalId}`, e);
    }
  }
  const claimed = new Set<string>();
  // A file's rows that are already here by ID can't also be another row's duplicate.
  for (const txn of input.added) {
    const feed = feedsByProvider.get(txn.providerAccountId);
    const found = feed?.file ? bySourceId.get(`${feed.connectionAccountId}|${txn.providerTxnId}`) : undefined;
    if (found) claimed.add(found.id);
  }
  /** Inserts planned in this page, by bank account and ID, so later entries in the page can change them. */
  const inserts = new Map<string, Extract<PageAction, { kind: "insert" }>>();
  const actions: PageAction[] = [];

  const closest = (txn: IdentifiedTxn, candidates: ExistingTxn[]): ExistingTxn | undefined =>
    candidates
      .filter(
        (e) => !claimed.has(e.id) && e.amount === txn.amount && Math.abs(daysBetween(e.date, txn.date)) <= MATCH_DAYS,
      )
      .sort(
        (a, b) =>
          Math.abs(daysBetween(a.date, txn.date)) - Math.abs(daysBetween(b.date, txn.date)) || (a.id < b.id ? -1 : 1),
      )[0];

  /** The pending transaction already in Allot that `txn` is the posted version of (step 3). */
  const pendingOf = (txn: IdentifiedTxn, feed: Feed): ExistingTxn | undefined => {
    if (txn.pending || !txn.pendingProviderTxnId) return undefined;
    const pending = bySourceId.get(`${feed.connectionAccountId}|${txn.pendingProviderTxnId}`);
    // A reconciled one linked while banks left those alone may say it's posted already.
    return pending && !pending.deleted && (pending.status === "pending" || pending.cleared === "reconciled")
      ? pending
      : undefined;
  };

  // Only what steps 1 to 3 leave can be something a person entered.
  const entered = matchEntered(
    input.added.flatMap((txn) => {
      const feed = feedsByProvider.get(txn.providerAccountId);
      if (
        !feed ||
        txn.date < feed.startDate ||
        bySourceId.has(`${feed.connectionAccountId}|${txn.providerTxnId}`) ||
        pendingOf(txn, feed)
      )
        return [];
      return [{ txn, accountId: feed.accountId }];
    }),
    input.existing,
    input.givenPayees,
  );

  // A file's rows by day and amount, so a row doesn't take the transaction another row has the very day of.
  const fileRows = new Map<string, IdentifiedTxn[]>();
  for (const txn of input.added) {
    if (!feedsByProvider.get(txn.providerAccountId)?.file) continue;
    const at = `${txn.date}|${txn.amount}`;
    fileRows.set(at, [...(fileRows.get(at) ?? []), txn]);
  }
  const hasOwnRow = (e: ExistingTxn, txn: IdentifiedTxn) =>
    e.date !== txn.date &&
    (fileRows.get(`${e.date}|${e.amount}`) ?? []).some((other) =>
      similarDescriptions(other.description, e.description),
    );

  for (const txn of input.added) {
    const feed = feedsByProvider.get(txn.providerAccountId);
    if (!feed) {
      actions.push({ kind: "skip", reason: "no_account", txn });
      continue;
    }
    if (txn.date < feed.startDate) {
      actions.push({ kind: "skip", reason: "before_start", txn });
      continue;
    }
    const key = `${feed.connectionAccountId}|${txn.providerTxnId}`;
    if (bySourceId.has(key) || inserts.has(key)) {
      actions.push({ kind: "skip", reason: "duplicate", txn });
      continue;
    }

    // 3. Pending → posted.
    if (!txn.pending && txn.pendingProviderTxnId) {
      const pendingKey = `${feed.connectionAccountId}|${txn.pendingProviderTxnId}`;
      const planned = inserts.get(pendingKey);
      if (planned) {
        // Pending and posted in one page: insert the posted one instead.
        inserts.delete(pendingKey);
        planned.txn = txn;
        inserts.set(key, planned);
        continue;
      }
      const pending = pendingOf(txn, feed);
      if (pending && !claimed.has(pending.id)) {
        claimed.add(pending.id);
        actions.push({ kind: "post_pending", existingId: pending.id, feed, txn });
        continue;
      }
    }

    const inAccount = input.existing.filter((e) => e.accountId === feed.accountId && !e.deleted);

    // 4. A transaction a person entered.
    const own = entered.get(txn);
    if (own) {
      claimed.add(own.id);
      actions.push({ kind: "match", existingId: own.id, feed, txn, previousSource: false });
      continue;
    }

    // 5. YNAB's.
    const fromYnab = closest(
      txn,
      input.existing.filter(
        (e) =>
          e.accountId === feed.accountId &&
          !e.deleted &&
          e.source === "ynab" &&
          e.connectionAccountId === null &&
          alike(txn, e),
      ),
    );
    if (fromYnab) {
      claimed.add(fromYnab.id);
      actions.push({ kind: "match", existingId: fromYnab.id, feed, txn, previousSource: true });
      continue;
    }

    // A file: the same transaction from any other source, or an earlier file.
    if (feed.file && !feed.anyway) {
      const same = closest(
        txn,
        inAccount
          .filter(
            (e) =>
              e.source !== "manual" &&
              e.source !== "settlement" &&
              e.source !== "adjustment" &&
              mayRepeat(feed, txn, e),
          )
          .filter((e) => similarDescriptions(txn.description, e.description) && !hasOwnRow(e, txn)),
      );
      if (same) {
        claimed.add(same.id);
        actions.push({
          kind: "skip",
          reason: "duplicate",
          txn,
          ...(same.date !== txn.date ? { sameAs: same.id } : {}),
        });
        continue;
      }
    }

    // A bank takes over what a file brought in, whenever it sends the same transaction.
    if (!feed.file) {
      const fromFile = closest(
        txn,
        inAccount
          .filter((e) => e.source === "file" && e.connectionAccountId !== feed.connectionAccountId)
          .filter((e) => similarDescriptions(txn.description, e.description)),
      );
      if (fromFile) {
        claimed.add(fromFile.id);
        actions.push({ kind: "match", existingId: fromFile.id, feed, txn, previousSource: true });
        continue;
      }
    }

    // The previous bank, just after the switch.
    if (feed.hasPreviousSource && txn.date < addDays(feed.startDate, OVERLAP_DAYS)) {
      const earlier = closest(
        txn,
        inAccount
          .filter((e) => e.connectionAccountId !== null && e.connectionAccountId !== feed.connectionAccountId)
          .filter((e) => similarDescriptions(txn.description, e.description)),
      );
      if (earlier) {
        claimed.add(earlier.id);
        actions.push({ kind: "match", existingId: earlier.id, feed, txn, previousSource: true });
        continue;
      }
    }

    const insert = { kind: "insert" as const, feed, txn };
    inserts.set(key, insert);
    actions.push(insert);
  }

  for (const txn of input.modified ?? []) {
    const feed = feedsByProvider.get(txn.providerAccountId);
    const key = feed ? `${feed.connectionAccountId}|${txn.providerTxnId}` : null;
    const planned = key ? inserts.get(key) : undefined;
    if (planned) {
      planned.txn = txn;
      continue;
    }
    const existing = key ? bySourceId.get(key) : undefined;
    if (!existing || existing.deleted) {
      actions.push({ kind: "ignore", providerTxnId: txn.providerTxnId });
    } else {
      actions.push({ kind: "modify", existingId: existing.id, txn });
    }
  }

  for (const { providerTxnId } of input.removed ?? []) {
    // A removal names only the transaction, not its account.
    let handled = false;
    for (const feed of input.feeds) {
      const key = `${feed.connectionAccountId}|${providerTxnId}`;
      const planned = inserts.get(key);
      if (planned) {
        inserts.delete(key);
        actions.splice(actions.indexOf(planned), 1);
        handled = true;
        break;
      }
      const existing = bySourceId.get(key);
      if (!existing || existing.deleted) continue;
      handled = true;
      // A pending transaction that posted in this page: banks also list the pending one as removed.
      if (claimed.has(existing.id)) break;
      if ((existing.source === "bank" || existing.source === "file") && !existing.isTransfer)
        actions.push({ kind: "remove", existingId: existing.id, wasPending: existing.status === "pending" });
      else actions.push({ kind: "unmatch", existingId: existing.id });
      break;
    }
    if (!handled) actions.push({ kind: "ignore", providerTxnId });
  }

  return actions;
}

/**
 * What a push batch's coverage implies (§9.1): this source's transactions dated inside a covered range
 * that the batch doesn't carry. Pending ones count as removed; posted ones are only flagged.
 */
export function coverageGaps(
  feeds: readonly Feed[],
  coverage: readonly { providerAccountId: string; from: string; to: string }[],
  sent: readonly IdentifiedTxn[],
  existing: readonly ExistingTxn[],
): { removed: { providerTxnId: string }[]; flagged: string[] } {
  const sentIds = new Set(sent.map((t) => `${t.providerAccountId}|${t.providerTxnId}`));
  const removed: { providerTxnId: string }[] = [];
  const flagged: string[] = [];
  for (const range of coverage) {
    const feed = feeds.find((f) => f.providerAccountId === range.providerAccountId);
    if (!feed) continue;
    for (const e of existing) {
      if (e.connectionAccountId !== feed.connectionAccountId || !e.externalId || e.deleted) continue;
      if (e.date < range.from || e.date > range.to || sentIds.has(`${range.providerAccountId}|${e.externalId}`))
        continue;
      if (e.status === "pending") removed.push({ providerTxnId: e.externalId });
      else flagged.push(e.id);
    }
  }
  return { removed, flagged };
}

/** The smallest change to an amount worth a note, in the currency's minor unit: $5.00. */
const NOTED_CHANGE = 500;

/** Whether an amount changed by more than a tip adds: over a quarter of what it was, and at least $5.00. */
export function changedALot(from: number, to: number): boolean {
  const change = Math.abs(to - from);
  return change >= NOTED_CHANGE && change * 4 > Math.abs(from);
}

/**
 * What a transaction came to when it was approved, if the bank's new amount is far enough from that to say so in
 * its account (product plan §4.6). Null when there's nothing to say. A note that's already there keeps its first
 * amount, so one that goes from $1.00 to $50.00 to $52.00 is told as one change.
 */
export function amountToNote(
  before: { status: "pending" | "posted"; needsReview: boolean; amount: number; approvedAmount: number | null },
  amount: number,
): number | null {
  const approved = before.approvedAmount ?? (before.status === "pending" && !before.needsReview ? before.amount : null);
  return approved !== null && changedALot(approved, amount) ? approved : null;
}

/**
 * New line amounts when a transaction's amount changes, so the lines still add up. One line takes the
 * new amount. A split puts the difference on its largest line (the first, on a tie) and is flagged for
 * review, since only the person knows which part changed.
 */
export function linesForAmount<L extends { id: string; amount: number }>(
  lines: readonly L[],
  amount: number,
): { lines: L[]; needsReview: boolean } {
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  if (total === amount || lines.length === 0) return { lines: [...lines], needsReview: false };
  if (lines.length === 1) return { lines: [{ ...lines[0]!, amount }], needsReview: false };
  let largest = 0;
  lines.forEach((l, i) => {
    if (Math.abs(l.amount) > Math.abs(lines[largest]!.amount)) largest = i;
  });
  return {
    lines: lines.map((l, i) => (i === largest ? { ...l, amount: l.amount + amount - total } : l)),
    needsReview: true,
  };
}
