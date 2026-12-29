/**
 * Approving transactions in their accounts (product plan §5.2, D30). Pure: what still needs a category,
 * the category a payee's history suggests, and which two transactions look like the sides of a transfer.
 */
import { daysBetween } from "./dates";

/** The most transactions to approve in one page of the list. */
export const APPROVALS_PAGE = 200;
/** How far apart two sides of a suggested transfer may be dated: a card payment posts a day or two later. */
export const TRANSFER_PAIR_DAYS = 4;
/** How far back a payee's history counts for a suggested category. */
export const HISTORY_DAYS = 730;
/** How many of a payee's latest transactions count for the category suggested while approving. */
export const HISTORY_USES = 10;

export interface ApprovalShape {
  /** Whether the transaction's own account is a budget account. */
  onBudget: boolean;
  /** For one side of a transfer: whether the other side's account is a budget account. Null otherwise. */
  otherOnBudget: boolean | null;
  lines: readonly { categoryId: string | null }[];
}

/**
 * Whether a transaction still needs a category before it can be approved. Only spending in a budget
 * account does: a transfer between two budget accounts has none, and neither does a tracking account.
 * Moving money to a tracking account is spending, so that side of the transfer needs one (§4.5).
 */
export function needsCategory(t: ApprovalShape): boolean {
  if (!t.onBudget) return false;
  if (t.otherOnBudget === true) return false;
  return t.lines.some((l) => l.categoryId === null);
}

/** How often a payee's approved, single-category transactions used a category, and when it last did. */
export interface PayeeHistory {
  payeeId: string;
  categoryId: string;
  uses: number;
  lastDate: string;
}

/** The suggested category for each payee: the one used most, then the one used most recently. */
export function suggestedCategories(history: readonly PayeeHistory[]): Map<string, string> {
  const best = new Map<string, PayeeHistory>();
  for (const row of history) {
    const current = best.get(row.payeeId);
    if (
      !current ||
      row.uses > current.uses ||
      (row.uses === current.uses &&
        (row.lastDate > current.lastDate || (row.lastDate === current.lastDate && row.categoryId < current.categoryId)))
    ) {
      best.set(row.payeeId, row);
    }
  }
  return new Map([...best].map(([payeeId, row]) => [payeeId, row.categoryId]));
}

/** The fewest shared transactions that make a payee usually shared: once may have been the exception. */
export const USUALLY_SHARED_USES = 2;

/** How many of a payee's latest approved transactions there are, and how many of them were shared. */
export interface SharedHistory {
  payeeId: string;
  uses: number;
  shared: number;
}

/** The payees whose latest transactions were mostly shared, to suggest sharing the next one. */
export function usuallyShared(history: readonly SharedHistory[]): Set<string> {
  return new Set(history.filter((h) => h.shared >= USUALLY_SHARED_USES && h.shared * 2 > h.uses).map((h) => h.payeeId));
}

/** A transaction that could be one side of a transfer: not already a transfer, and not split. */
export interface PairCandidate {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  /** Waiting to be approved. A suggested pair has at least one side waiting. */
  toApprove: boolean;
}

/**
 * Suggested transfers: money out of one account and the same amount into another, dated within
 * `TRANSFER_PAIR_DAYS`. Each transaction is in one pair at most. A pair of two waiting to be approved
 * comes first (both came from the bank), then the closest dates. Answers each side's partner.
 */
export function transferPairs(rows: readonly PairCandidate[]): Map<string, string> {
  const outs = rows.filter((r) => r.amount < 0);
  const ins = new Map<number, PairCandidate[]>();
  for (const r of rows) if (r.amount > 0) ins.set(r.amount, [...(ins.get(r.amount) ?? []), r]);

  const options: { out: PairCandidate; into: PairCandidate; both: boolean; gap: number }[] = [];
  for (const out of outs) {
    for (const into of ins.get(-out.amount) ?? []) {
      if (into.accountId === out.accountId) continue;
      if (!out.toApprove && !into.toApprove) continue;
      const gap = Math.abs(daysBetween(out.date, into.date));
      if (gap > TRANSFER_PAIR_DAYS) continue;
      options.push({ out, into, both: out.toApprove && into.toApprove, gap });
    }
  }
  options.sort(
    (a, b) =>
      Number(b.both) - Number(a.both) ||
      a.gap - b.gap ||
      a.out.id.localeCompare(b.out.id) ||
      a.into.id.localeCompare(b.into.id),
  );

  const partner = new Map<string, string>();
  for (const { out, into } of options) {
    if (partner.has(out.id) || partner.has(into.id)) continue;
    partner.set(out.id, into.id);
    partner.set(into.id, out.id);
  }
  return partner;
}
