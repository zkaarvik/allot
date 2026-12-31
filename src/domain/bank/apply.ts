/**
 * Deciding what a page of bank data does to an account (technical design §9.2). Pure: the service reads
 * the rows this needs, calls `planPage`, turns the actions into row changes, and writes them with the
 * new cursor in one batch.
 *
 * For each added transaction, in order:
 * 1. skip it if its bank account feeds no Allot account, or it's dated before the account's start (the
 *    later of where banks take over from YNAB and the day its source became active), unless step 3 applies;
 * 2. skip it if this source already sent it (deleted rows count, so deleting one keeps it away), to this account
 *    or to one its bank account fed before;
 * 3. pending → posted: update the pending transaction in place, keeping what the person set, whatever its date
 *    and even in the account its bank account fed before. If its amount changed to that of an unmatched one, it
 *    waits to be approved again, where that one is offered;
 * 4. match a transaction a person entered (manual or settlement, not yet matched) in the same account:
 *    same amount, dated within 4 days of the purchase or its posting, a similar payee first, then the closest
 *    date. One the person named something else isn't matched but offered while approving. One whose bank
 *    transaction this page removes can match too, since a bank may not say which pending one it posted;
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
/**
 * How long before a bank transaction one it may be is dated and still offered while approving. Banks can take
 * most of a week to post, and the purchase's own date isn't kept. Under a week, so last week's isn't offered.
 */
export const OFFER_DAYS_BEFORE = 6;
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
  /** Set by `planPage`: the page removes the bank transaction it was matched to, so it can match another. */
  freed?: boolean;
  /**
   * This source sent it to an account it fed before, and sends it again to the one it feeds now. This one stays
   * as it is: what the page says about its ID is about the other.
   */
  leftBehind?: boolean;
}

export type SkipReason = "no_account" | "before_start" | "duplicate";

/** `review`: its new amount is that of an unmatched transaction, so it's approved again, with that one offered. */
export type PageAction =
  /** `sameAs`: a file's row left out because it's like this transaction from another day, which may be wrong. */
  | { kind: "skip"; reason: SkipReason; txn: IdentifiedTxn; sameAs?: string }
  | { kind: "insert"; feed: Feed; txn: IdentifiedTxn }
  /** Step 3: the pending transaction `existingId` has posted as `txn`. */
  | { kind: "post_pending"; existingId: string; feed: Feed; txn: IdentifiedTxn; review?: boolean }
  /** Steps 4 and 5: `existingId` is this bank transaction; the bank's data fills it in. */
  | { kind: "match"; existingId: string; feed: Feed; txn: IdentifiedTxn; previousSource: boolean }
  | { kind: "modify"; existingId: string; txn: IdentifiedTxn; review?: boolean }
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
   * (deleted ones too), and rows dated in the `matchWindow` of the page's added and modified transactions.
   * Also what an account the bank fed before still follows (`loadExisting` in services/bankSync.ts).
   */
  existing: readonly ExistingTxn[];
  /** What this source sent to an account it fed before, by `sourceKey`. It stays as it is there, and isn't added again. */
  elsewhere?: ReadonlySet<string>;
  /** The payee someone gave each added transaction's bank name, by its bank ID. An entry with that payee is alike, whatever the bank's text. */
  givenPayees?: ReadonlyMap<string, string>;
}

/** Words every bank adds, which say nothing about the merchant. */
const NOISE = new Set([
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

/**
 * The lowercase words of a name, without the ones every bank adds and reference numbers. Short numbers can be
 * a name ("7-11"), but beside only a bank's words they're a date or a reference ("POS PURCHASE 12/05").
 */
function nameParts(text: string): string[] {
  const all = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w);
  const parts = all.filter((w) => !NOISE.has(w) && !/^\d{3,}$/.test(w));
  return all.some((w) => NOISE.has(w)) && parts.every((w) => /^\d+$/.test(w)) ? [] : parts;
}

/** The words long enough to compare by themselves. */
const words = (parts: readonly string[]) => new Set(parts.filter((w) => w.length >= 3));

/** Whether some of `parts` in a row spell `name`: "a", "w" and "aw" are both "aw". */
function spells(parts: readonly string[], name: string): boolean {
  return parts.some((_, start) => {
    let joined = "";
    for (let i = start; i < parts.length && joined.length < name.length; i++) joined += parts[i];
    return joined === name;
  });
}

/**
 * Whether a bank description and an earlier source's payee look like the same merchant: a shared word,
 * or one inside the other with spaces taken out ("TIMHORTONS" and "Tim Hortons"). A name with only short
 * words ("A&W") has to be in the other whole. Text that names nobody, on either side, counts as alike,
 * since the amount and date already agree.
 */
export function similarDescriptions(a: string | null, b: string | null): boolean {
  const pa = nameParts(a ?? "");
  const pb = nameParts(b ?? "");
  if (pa.length === 0 || pb.length === 0) return true;
  const wa = words(pa);
  const wb = words(pb);
  if (wa.size === 0 || wb.size === 0)
    return (wa.size === 0 && spells(pb, pa.join(""))) || (wb.size === 0 && spells(pa, pb.join("")));
  for (const w of wa) if (wb.has(w)) return true;
  const ca = [...wa].join("");
  const cb = [...wb].join("");
  return ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca));
}

/**
 * Whether a bank transaction looks like one already in Allot: by its payee or the bank text it came with. A
 * transfer has neither, unless it was matched before: then it has the text of the one the bank removed.
 */
function alike(txn: IdentifiedTxn, e: ExistingTxn): boolean {
  if (e.isTransfer && !e.freed) return true;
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

/** The dates an entry can have and match or be offered for a bank transaction. */
export function matchWindow(txn: Pick<BankTxn, "date" | "authorizedDate">): { from: string; to: string } {
  const from = addDays(txn.date, -OFFER_DAYS_BEFORE);
  const to = addDays(txn.date, MATCH_DAYS);
  if (!txn.authorizedDate) return { from, to };
  const bought = [addDays(txn.authorizedDate, -MATCH_DAYS), addDays(txn.authorizedDate, MATCH_DAYS)] as const;
  return { from: bought[0] < from ? bought[0] : from, to: bought[1] > to ? bought[1] : to };
}

/**
 * How many days an entry is from a bank transaction, or null if it's too far to match. People enter the day
 * they bought something, and the bank may post it days later, so the purchase's date counts first.
 */
function enteredGap(date: string, txn: IdentifiedTxn): number | null {
  const gaps = [txn.authorizedDate, txn.date].flatMap((d) => (d ? [Math.abs(daysBetween(date, d))] : []));
  return gaps.some((gap) => gap <= MATCH_DAYS) ? gaps[0]! : null;
}

/** Whether an entry's date is close enough to a bank transaction's to offer it while approving. */
function offerable(entryDate: string, bankDate: string): boolean {
  return entryDate >= addDays(bankDate, -OFFER_DAYS_BEFORE) && entryDate <= addDays(bankDate, MATCH_DAYS);
}

/**
 * The transaction a person entered that each of the page's is (step 4), by the bank's transaction. The
 * whole page is matched at once, a similar payee first, then the closest dates: otherwise the first of two
 * for the same amount would take the entry meant for the second. An entry named something else, such as
 * "Lunch" where the bank writes the restaurant, may be another purchase whose own transaction hasn't come
 * yet, so it's left for the person to say (`sameTransactions`). A settlement or a schedule was expected at
 * this amount and date, and its name is often nothing like the bank's, so those match last instead. Not one
 * that was matched before (`freed`): the bank's text for it is known, so another's isn't it.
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
      const gap = enteredGap(e.date, txn);
      if (gap === null) return [];
      // An entry with no payee, or a transfer, says nothing either way.
      const named = !e.isTransfer && !!e.description?.trim();
      const like = alike(txn, e) || (!!e.payeeId && givenPayees?.get(txn.providerTxnId) === e.payeeId);
      if (!like && (e.freed || (e.source !== "settlement" && !e.scheduled))) return [];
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
 * same amount around its date (`offerable`), whatever it's called. Each is offered once, the closest dates first.
 */
export function sameTransactions(
  waiting: readonly SameCandidate[],
  unmatched: readonly SameCandidate[],
): Map<string, string> {
  const options = waiting.flatMap((w) =>
    unmatched
      .filter((u) => u.accountId === w.accountId && u.amount === w.amount && offerable(u.date, w.date))
      .map((u) => ({ w: w.id, u: u.id, gap: Math.abs(daysBetween(u.date, w.date)) })),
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

/** One of a source's transactions: its bank account and the bank's ID. */
export const sourceKey = (connectionAccountId: string, externalId: string) => `${connectionAccountId}|${externalId}`;

export function planPage(input: PageInput): PageAction[] {
  const feedsByProvider = new Map(input.feeds.map((f) => [f.providerAccountId, f]));
  const sourceIds = new Set(input.feeds.map((f) => f.connectionAccountId));
  /** This source's rows by bank account and ID. */
  const bySourceId = new Map<string, ExistingTxn>();
  for (const e of input.existing) {
    if (e.connectionAccountId && e.externalId && sourceIds.has(e.connectionAccountId) && !e.leftBehind) {
      bySourceId.set(sourceKey(e.connectionAccountId, e.externalId), e);
    }
  }
  /** Whether this source already sent it, to the account it feeds now or one it fed before (step 2). */
  const isHere = (feed: Feed, txn: IdentifiedTxn) => {
    const key = sourceKey(feed.connectionAccountId, txn.providerTxnId);
    return bySourceId.has(key) || (input.elsewhere?.has(key) ?? false);
  };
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

  const removedIds = new Set((input.removed ?? []).map((r) => r.providerTxnId));
  /** The pending transaction that each of the page's has posted (step 3). */
  const posts = new Map<IdentifiedTxn, ExistingTxn>();
  const posting = new Set<string>();
  const post = (txn: IdentifiedTxn, pending: ExistingTxn | undefined) => {
    if (!pending || posting.has(pending.id)) return;
    posts.set(txn, pending);
    posting.add(pending.id);
  };
  const fresh = input.added.flatMap((txn) => {
    const feed = feedsByProvider.get(txn.providerAccountId);
    return feed && !isHere(feed, txn) ? [{ txn, feed }] : [];
  });
  for (const { txn, feed } of fresh) post(txn, pendingOf(txn, feed));
  // One left in an account the bank fed before can't match by step 4, which looks in the account it feeds now.
  for (const { txn, feed } of fresh) {
    if (txn.pending || txn.pendingProviderTxnId || removedIds.has(txn.providerTxnId)) continue;
    const gap = (e: ExistingTxn) => enteredGap(e.date, txn);
    const left = input.existing.filter(
      (e) =>
        e.accountId !== feed.accountId &&
        e.connectionAccountId === feed.connectionAccountId &&
        e.status === "pending" &&
        !e.deleted &&
        !posting.has(e.id) &&
        removedIds.has(e.externalId ?? "") &&
        e.amount === txn.amount &&
        gap(e) !== null &&
        alike(txn, e),
    );
    post(txn, left.sort((a, b) => gap(a)! - gap(b)! || (a.id < b.id ? -1 : 1))[0]);
  }
  // The bank removes what these were matched to. Unless it's a pending one posting, they're free to match what
  // the page adds: the posted transaction doesn't always say which pending one it was.
  const existing = input.existing.map((e) =>
    (e.source === "manual" || e.source === "settlement" || e.source === "ynab") &&
    e.connectionAccountId !== null &&
    sourceIds.has(e.connectionAccountId) &&
    e.externalId !== null &&
    removedIds.has(e.externalId) &&
    !e.leftBehind &&
    !posting.has(e.id)
      ? { ...e, connectionAccountId: null, externalId: null, freed: true }
      : e,
  );

  /**
   * Whether a transaction the bank created takes a new amount that an unmatched one has, such as a meal
   * entered with its tip. It was added, and maybe approved, while the amounts differed, so nothing offered them.
   */
  const nowLikeAnother = (own: ExistingTxn, txn: IdentifiedTxn) =>
    (own.source === "bank" || own.source === "file") &&
    !own.isTransfer &&
    own.amount !== txn.amount &&
    existing.some(
      (e) =>
        e.accountId === own.accountId &&
        !e.deleted &&
        !claimed.has(e.id) &&
        e.connectionAccountId === null &&
        (e.source === "manual" || e.source === "settlement" || e.source === "ynab") &&
        e.amount === txn.amount &&
        offerable(e.date, txn.date),
    );

  // Only what steps 1 to 3 leave, and the page doesn't take away again, can be something a person entered.
  const entered = matchEntered(
    input.added.flatMap((txn) => {
      const feed = feedsByProvider.get(txn.providerAccountId);
      if (
        !feed ||
        txn.date < feed.startDate ||
        removedIds.has(txn.providerTxnId) ||
        isHere(feed, txn) ||
        posts.has(txn)
      )
        return [];
      return [{ txn, accountId: feed.accountId }];
    }),
    existing,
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
    // 3. Pending → posted. Before step 1: the pending one is already here, whatever date it posts on.
    const pending = posts.get(txn);
    if (pending && !claimed.has(pending.id)) {
      claimed.add(pending.id);
      actions.push({ kind: "post_pending", existingId: pending.id, feed, txn });
      continue;
    }
    if (txn.date < feed.startDate) {
      actions.push({ kind: "skip", reason: "before_start", txn });
      continue;
    }
    const key = `${feed.connectionAccountId}|${txn.providerTxnId}`;
    if (isHere(feed, txn) || inserts.has(key)) {
      actions.push({ kind: "skip", reason: "duplicate", txn });
      continue;
    }

    // Pending and posted in one page: insert the posted one instead.
    if (!txn.pending && txn.pendingProviderTxnId) {
      const pendingKey = `${feed.connectionAccountId}|${txn.pendingProviderTxnId}`;
      const planned = inserts.get(pendingKey);
      if (planned) {
        inserts.delete(pendingKey);
        planned.txn = txn;
        inserts.set(key, planned);
        continue;
      }
    }

    const inAccount = existing.filter((e) => e.accountId === feed.accountId && !e.deleted);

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
      existing.filter(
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

  // Once the page's own matches are made, so one of those isn't offered as well.
  for (const action of actions) {
    if (action.kind !== "post_pending") continue;
    const own = input.existing.find((e) => e.id === action.existingId)!;
    if (nowLikeAnother(own, action.txn)) action.review = true;
  }

  for (const txn of input.modified ?? []) {
    const feed = feedsByProvider.get(txn.providerAccountId);
    const key = feed ? `${feed.connectionAccountId}|${txn.providerTxnId}` : null;
    const planned = key ? inserts.get(key) : undefined;
    if (planned) {
      planned.txn = txn;
      continue;
    }
    const own = key ? bySourceId.get(key) : undefined;
    if (!own || own.deleted) {
      actions.push({ kind: "ignore", providerTxnId: txn.providerTxnId });
    } else {
      actions.push({
        kind: "modify",
        existingId: own.id,
        txn,
        ...(nowLikeAnother(own, txn) ? { review: true } : {}),
      });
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
      const own = bySourceId.get(key);
      if (!own || own.deleted) continue;
      handled = true;
      // A pending transaction that posted in this page, by its ID or by matching: banks also list the pending one as removed.
      if (claimed.has(own.id)) break;
      if ((own.source === "bank" || own.source === "file") && !own.isTransfer)
        actions.push({ kind: "remove", existingId: own.id, wasPending: own.status === "pending" });
      else actions.push({ kind: "unmatch", existingId: own.id });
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
