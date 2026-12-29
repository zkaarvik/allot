import { describe, expect, it } from "vitest";
import {
  APPROVALS_PAGE,
  HISTORY_USES,
  suggestedCategories,
  transferPairs,
  usuallyShared,
} from "../../domain/approvals";
import { addDays } from "../../domain/dates";
import {
  type ApprovalItem,
  approvalRun,
  type ApprovalsData,
  approvalsView,
  type ApprovalsView,
  approveInParts,
  restStands,
  without,
} from "./approvals";

type Line = ApprovalItem["lines"][number];
const SHARED = {} as NonNullable<Line["shared"]>;

function item(id: string, over: Partial<ApprovalItem> & { categoryId?: string; shared?: boolean } = {}): ApprovalItem {
  const { categoryId = null, shared = false, ...rest } = over;
  return {
    id,
    accountId: "chequing",
    date: "2026-12-01",
    amount: -1000,
    payee: "Costco",
    transferTransactionId: null,
    needsCategory: categoryId === null,
    lines: [{ id: `line ${id}`, categoryId, amount: -1000, shared: shared ? SHARED : null }],
    suggestedCategoryId: null,
    suggestedShared: false,
    suggestedSame: null,
    suggestedTransfer: null,
    ...rest,
  } as ApprovalItem;
}
const view = (transactions: ApprovalItem[], total = transactions.length): ApprovalsView => ({
  total,
  transactions,
  vanished: [],
});
const partner = (id: string) => ({ id, accountId: "savings", date: "2026-12-01", amount: 1000, waiting: true });

describe("restStands", () => {
  const groceries = { suggestedCategoryId: "groceries" };

  it("holds while the payee's others already suggest the category, or are another payee's", () => {
    const t = item("a", groceries);
    expect(restStands(view([item("b", groceries)]), [{ t, categoryId: "groceries" }])).toBe(true);
    expect(restStands(view([item("b", { payee: "Netflix" })]), [{ t, categoryId: "dining" }])).toBe(true);
    // One that has its category isn't suggested one.
    expect(restStands(view([item("b", { categoryId: "fuel" })]), [{ t, categoryId: "groceries" }])).toBe(true);
  });

  it("doesn't when the category is another than the payee's others suggest, given on the way or already there", () => {
    const left = view([item("b", groceries)]);
    expect(restStands(left, [{ t: item("a"), categoryId: "dining" }])).toBe(false);
    expect(restStands(left, [{ t: item("a", { categoryId: "dining" }) }])).toBe(false);
    expect(restStands(view([item("b")]), [{ t: item("a"), categoryId: "dining" }])).toBe(false);
  });

  it("doesn't when sharing differs from what's said of the payee's others", () => {
    const usual = { categoryId: "groceries", suggestedShared: true };
    const shared = { t: item("a", { categoryId: "groceries", shared: true }) };
    const unshared = { t: item("a", { categoryId: "groceries" }) };
    expect(restStands(view([item("b", usual)]), [shared])).toBe(true);
    expect(restStands(view([item("b", usual)]), [unshared])).toBe(false);
    expect(restStands(view([item("b", { categoryId: "groceries" })]), [shared])).toBe(false);
    // Nothing is said of one that's shared already.
    expect(restStands(view([item("b", { categoryId: "groceries", shared: true })]), [unshared])).toBe(true);
  });

  it("doesn't when one was half of a suggested pair, or may have been one already there", () => {
    const rest = view([item("b", { payee: "Netflix" })]);
    expect(restStands(rest, [{ t: item("a", { suggestedTransfer: partner("z") }) }])).toBe(false);
    expect(
      restStands(rest, [{ t: item("a", { suggestedSame: { id: "z", date: "2026-12-01", payee: "Costco" } }) }]),
    ).toBe(false);
    const other = view([item("b", { payee: "Netflix", suggestedTransfer: partner("a") })]);
    expect(restStands(other, [{ t: item("a") }])).toBe(false);
  });

  it("doesn't when the list has the approved one again", () => {
    const t = item("a", { payee: "Netflix" });
    expect(restStands(view([t]), [{ t, categoryId: "fun" }])).toBe(false);
  });

  it("only holds when the server would answer the same, whatever is approved", () => {
    // A small random generator with a seed, so a failure can be repeated.
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    interface Row {
      id: string;
      payee: string;
      date: string;
      accountId: string;
      amount: number;
      categoryId: string | null;
      shared: boolean;
      waiting: boolean;
    }
    /** What the server answers, by the same rules as `queries/approvals.ts`. */
    const answer = (rows: Row[]): ApprovalsView => {
      const latest = [
        ...Map.groupBy(
          rows.filter((r) => !r.waiting),
          (r) => r.payee,
        ),
      ].map(([payeeId, own]) => ({
        payeeId,
        own: own.sort((a, b) => (a.date + a.id < b.date + b.id ? 1 : -1)).slice(0, HISTORY_USES),
      }));
      const categories = suggestedCategories(
        latest.flatMap(({ payeeId, own }) =>
          [...Map.groupBy(own, (r) => r.categoryId!)].map(([categoryId, uses]) => ({
            payeeId,
            categoryId,
            uses: uses.length,
            lastDate: uses[0]!.date,
          })),
        ),
      );
      const often = usuallyShared(
        latest.map(({ payeeId, own }) => ({ payeeId, uses: own.length, shared: own.filter((r) => r.shared).length })),
      );
      const pairs = transferPairs(rows.map((r) => ({ ...r, toApprove: r.waiting })));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return view(
        rows
          .filter((r) => r.waiting)
          .map((r) => {
            const other = byId.get(pairs.get(r.id) ?? "");
            return item(r.id, {
              payee: r.payee,
              date: r.date,
              accountId: r.accountId,
              amount: r.amount,
              shared: r.shared,
              ...(r.categoryId ? { categoryId: r.categoryId } : {}),
              suggestedCategoryId: r.categoryId ? null : (categories.get(r.payee) ?? null),
              suggestedShared: !r.shared && often.has(r.payee),
              suggestedTransfer: other
                ? {
                    id: other.id,
                    accountId: other.accountId,
                    date: other.date,
                    amount: other.amount,
                    waiting: other.waiting,
                  }
                : null,
            });
          }),
      );
    };

    let held = 0;
    for (let round = 0; round < 3000; round++) {
      const rows = Array.from({ length: 24 }, (_, i): Row => {
        const waiting = i < 8;
        return {
          id: `t${String(i).padStart(2, "0")}`,
          payee: `Payee ${random(2)}`,
          date: addDays("2026-12-01", random(12)),
          accountId: `account ${random(3)}`,
          amount: (random(2) ? 1 : -1) * (1 + random(40)),
          categoryId: waiting && random(3) ? null : `category ${random(3)}`,
          shared: random(2) === 1,
          waiting,
        };
      });
      const before = answer(rows);
      const chosen = before.transactions.slice(0, 1 + random(2)).map((t) => ({
        t,
        categoryId: t.needsCategory ? (t.suggestedCategoryId ?? "category 0") : undefined,
      }));
      const gone = new Map(chosen.map((c) => [c.t.id, c.categoryId]));
      const left = view(before.transactions.filter((t) => !gone.has(t.id)));
      if (!restStands(left, chosen)) continue;
      held++;
      const after = rows.map((r) =>
        gone.has(r.id) ? { ...r, waiting: false, categoryId: gone.get(r.id) ?? r.categoryId } : r,
      );
      expect(left).toEqual(answer(after));
    }
    expect(held).toBeGreaterThan(100);
  });
});

describe("without", () => {
  /** A list with this many loaded, in full pages, of the ones that wait. */
  function loaded(count: number, total: number): ApprovalsData {
    const items = Array.from({ length: count }, (_, i) => item(`t${i}`));
    const pages = Array.from({ length: Math.ceil(count / APPROVALS_PAGE) }, (_, i) => {
      const transactions = items.slice(i * APPROVALS_PAGE, (i + 1) * APPROVALS_PAGE);
      const more = (i + 1) * APPROVALS_PAGE < total;
      return {
        total: i === 0 ? total : null,
        transactions,
        nextCursor: more ? `2026-12-01|${transactions.at(-1)!.id}` : null,
        vanished: [],
      };
    });
    return { pages, pageParams: pages.map((_, i) => (i === 0 ? null : pages[i - 1]!.nextCursor)) };
  }
  const ids = (from: number, to: number) => new Set(Array.from({ length: to - from }, (_, i) => `t${from + i}`));

  it("keeps the rest in order, in as few pages as hold them, with the same next page to load", () => {
    const left = without(loaded(600, 900), ids(100, 350));
    expect(left.pages.map((p) => p.transactions.length)).toEqual([200, 150]);
    expect(approvalsView(left).transactions.map((t) => t.id)).toEqual([...ids(0, 100), ...ids(350, 600)]);
    expect(approvalsView(left).total).toBe(650);
    expect(left.pages.map((p) => p.nextCursor)).toEqual(["2026-12-01|t449", "2026-12-01|t599"]);
    expect(left.pageParams).toEqual([null, "2026-12-01|t449"]);
  });

  it("goes back to one page, with more to load, once all that were loaded are gone", () => {
    const left = without(loaded(600, 900), ids(0, 600));
    expect(left).toEqual({
      pages: [{ total: 300, transactions: [], nextCursor: "2026-12-01|t599", vanished: [] }],
      pageParams: [null],
    });
  });
});

describe("approveInParts", () => {
  /** A server that saves the part numbered `failsAt`, but loses its answer once. */
  function server(failsAt = 0) {
    const parts: { ids: string[]; key: string }[] = [];
    const saved = new Map<string, { activityId: string; value: { approved: string[] } }>();
    const send = (items: { transactionId: string }[], key: string) => {
      const ids = items.map((i) => i.transactionId);
      parts.push({ ids, key });
      if (!saved.has(key)) saved.set(key, { activityId: `change ${saved.size + 1}`, value: { approved: ids } });
      return parts.length === failsAt ? Promise.reject(new Error("Lost")) : Promise.resolve(saved.get(key)!);
    };
    return { parts, send };
  }
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ transactionId: `t${i}` }));

  it("sends them all, at most 100 at a time, each part with its own key", async () => {
    const { parts, send } = server();
    const run = await approveInParts(approvalRun(many(450)), send);
    expect(parts.map((p) => p.ids.length)).toEqual([100, 100, 100, 100, 50]);
    expect(parts.flatMap((p) => p.ids)).toEqual(many(450).map((t) => t.transactionId));
    expect(new Set(parts.map((p) => p.key)).size).toBe(5);
    expect(run.approved).toBe(450);
    expect(run.activityIds).toEqual(["change 1", "change 2", "change 3", "change 4", "change 5"]);
  });

  it("goes on from the part that failed, with its key", async () => {
    const { parts, send } = server(2);
    const run = approvalRun(many(250));
    await expect(approveInParts(run, send)).rejects.toThrow("Lost");
    expect([run.approved, run.sent.size, run.activityIds]).toEqual([100, 100, ["change 1"]]);
    await approveInParts(run, send);
    expect(parts[2]).toEqual(parts[1]);
    expect(run.approved).toBe(250);
  });
});
