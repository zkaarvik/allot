import { describe, expect, it } from "vitest";
import {
  type ExistingTxn,
  type Feed,
  type IdentifiedTxn,
  coverageGaps,
  linesForAmount,
  planPage,
  sameTransactions,
  similarDescriptions,
  sourceKey,
} from "./apply";

const feed: Feed = {
  providerAccountId: "scotia-chq",
  connectionAccountId: "ca-td",
  accountId: "acc-chq",
  startDate: "2026-12-01",
  hasPreviousSource: false,
};

let nextId = 0;
const bank = (over: Partial<IdentifiedTxn> = {}): IdentifiedTxn => ({
  providerTxnId: `b${++nextId}`,
  providerAccountId: "scotia-chq",
  date: "2026-12-10",
  amount: -1250,
  description: "TIM HORTONS #1234",
  pending: false,
  ...over,
});

const row = (over: Partial<ExistingTxn> = {}): ExistingTxn => ({
  id: `t${++nextId}`,
  accountId: "acc-chq",
  date: "2026-12-10",
  amount: -1250,
  status: "posted",
  cleared: "uncleared",
  source: "manual",
  externalId: null,
  connectionAccountId: null,
  description: null,
  isTransfer: false,
  deleted: false,
  ...over,
});

/** A row this source created. */
const fromBank = (externalId: string, over: Partial<ExistingTxn> = {}) =>
  row({ source: "bank", externalId, connectionAccountId: "ca-td", cleared: "cleared", ...over });

const kinds = (actions: ReturnType<typeof planPage>) =>
  actions.map((a) => {
    switch (a.kind) {
      case "skip":
        return `skip ${a.reason}`;
      case "insert":
        return `insert ${a.txn.providerTxnId}`;
      case "ignore":
        return `ignore ${a.providerTxnId}`;
      case "match":
        return `match ${a.existingId}${a.previousSource ? " (previous source)" : ""}`;
      default:
        return `${a.kind} ${a.existingId}`;
    }
  });

describe("planPage: a pending transaction in the account its bank account fed before", () => {
  const removed = [{ providerTxnId: "p" }];
  const left = (over: Partial<ExistingTxn> = {}) =>
    fromBank("p", { accountId: "acc-old", date: "2026-11-30", status: "pending", description: "Tim Hortons", ...over });

  it("posts where it is, whether that's before or after the change", () => {
    for (const date of ["2026-11-30", "2026-12-02"]) {
      const pending = left();
      const added = [bank({ date, pendingProviderTxnId: "p", amount: -1500 })];
      expect(kinds(planPage({ feeds: [feed], added, removed, existing: [pending] }))).toEqual([
        `post_pending ${pending.id}`,
      ]);
    }
  });

  it("posts there without being named, when the page removes it and they're alike", () => {
    for (const date of ["2026-11-30", "2026-12-02"]) {
      for (const pending of [left(), left({ source: "manual", description: "Coffee", bankText: "TIM HORTONS" })]) {
        expect(kinds(planPage({ feeds: [feed], added: [bank({ date })], removed, existing: [pending] }))).toEqual([
          `post_pending ${pending.id}`,
        ]);
      }
    }
  });

  it("isn't taken by a transaction that's unlike it, or while the bank still has it", () => {
    const pending = left();
    const added = [bank({ providerTxnId: "x", date: "2026-12-02", description: "ESSO" })];
    expect(kinds(planPage({ feeds: [feed], added, removed, existing: [pending] }))).toEqual([
      "insert x",
      `remove ${pending.id}`,
    ]);
    const alike = [bank({ providerTxnId: "y", date: "2026-12-02" })];
    expect(kinds(planPage({ feeds: [feed], added: alike, existing: [pending] }))).toEqual(["insert y"]);
  });
});

describe("planPage: a transaction that posted in the account its bank account fed before", () => {
  it("is skipped, and leaves one entered in the new account for another to match", () => {
    const entered = row({ amount: bank().amount, description: "Tim Hortons" });
    const elsewhere = new Set([sourceKey(feed.connectionAccountId, "a")]);
    const plan = (ids: string[]) =>
      kinds(
        planPage({
          feeds: [feed],
          added: ids.map((providerTxnId) => bank({ providerTxnId })),
          existing: [entered],
          elsewhere,
        }),
      );
    expect(plan(["a"])).toEqual(["skip duplicate"]);
    expect(plan(["a", "b"])).toEqual(["skip duplicate", `match ${entered.id}`]);
  });
});

describe("planPage: added transactions", () => {
  it("inserts a new transaction", () => {
    expect(kinds(planPage({ feeds: [feed], added: [bank({ providerTxnId: "x" })], existing: [] }))).toEqual([
      "insert x",
    ]);
  });

  it("skips accounts that feed nothing and dates before the start", () => {
    const actions = planPage({
      feeds: [feed],
      added: [
        bank({ providerAccountId: "td-visa" }),
        bank({ date: "2026-11-30" }),
        bank({ date: "2026-12-01", providerTxnId: "first" }),
      ],
      existing: [],
    });
    expect(kinds(actions)).toEqual(["skip no_account", "skip before_start", "insert first"]);
  });

  it("skips what this source already sent, even if it was deleted, and repeats within the page", () => {
    const actions = planPage({
      feeds: [feed],
      added: [
        bank({ providerTxnId: "a" }),
        bank({ providerTxnId: "d" }),
        bank({ providerTxnId: "n", amount: -1 }),
        bank({ providerTxnId: "n", amount: -1 }),
      ],
      existing: [fromBank("a"), fromBank("d", { deleted: true })],
    });
    expect(kinds(actions)).toEqual(["skip duplicate", "skip duplicate", "insert n", "skip duplicate"]);
  });

  it("doesn't treat another source's ID as a duplicate", () => {
    const actions = planPage({
      feeds: [feed],
      added: [bank({ providerTxnId: "a", amount: -999 })],
      existing: [row({ source: "ynab", externalId: "a" }), fromBank("a", { connectionAccountId: "ca-other" })],
    });
    expect(kinds(actions)).toEqual(["insert a"]);
  });

  describe("pending → posted", () => {
    it("updates the pending transaction in place", () => {
      const pending = fromBank("p1", { status: "pending", cleared: "uncleared" });
      const actions = planPage({
        feeds: [feed],
        added: [bank({ providerTxnId: "posted1", pendingProviderTxnId: "p1", amount: -1500 })],
        existing: [pending],
      });
      expect(kinds(actions)).toEqual([`post_pending ${pending.id}`]);
    });

    it("ignores the pending one's removal that comes with its posting", () => {
      const pending = fromBank("p1", { status: "pending", cleared: "uncleared" });
      const actions = planPage({
        feeds: [feed],
        added: [bank({ providerTxnId: "posted1", pendingProviderTxnId: "p1" })],
        removed: [{ providerTxnId: "p1" }],
        existing: [pending],
      });
      expect(kinds(actions)).toEqual([`post_pending ${pending.id}`]);
    });

    it("inserts the posted one when the pending one came in the same page", () => {
      const actions = planPage({
        feeds: [feed],
        added: [
          bank({ providerTxnId: "p1", pending: true }),
          bank({ providerTxnId: "posted1", pendingProviderTxnId: "p1", amount: -1500 }),
        ],
        existing: [],
      });
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        kind: "insert",
        txn: { providerTxnId: "posted1", amount: -1500, pending: false },
      });
    });

    it("inserts the posted one when the pending one was deleted", () => {
      const actions = planPage({
        feeds: [feed],
        added: [bank({ providerTxnId: "posted1", pendingProviderTxnId: "p1", amount: -7 })],
        existing: [fromBank("p1", { status: "pending", deleted: true, amount: -7 })],
      });
      expect(kinds(actions)).toEqual(["insert posted1"]);
    });
  });

  describe("matching what a person entered", () => {
    it("matches the same amount within 4 days, the closest date first", () => {
      const far = row({ date: "2026-12-06" });
      const near = row({ date: "2026-12-12" });
      const tooFar = row({ date: "2026-12-15" });
      const actions = planPage({ feeds: [feed], added: [bank()], existing: [far, tooFar, near] });
      expect(kinds(actions)).toEqual([`match ${near.id}`]);
    });

    it("matches each entered transaction once", () => {
      const entered = row();
      const actions = planPage({
        feeds: [feed],
        added: [bank({ providerTxnId: "a" }), bank({ providerTxnId: "b" })],
        existing: [entered],
      });
      expect(kinds(actions)).toEqual([`match ${entered.id}`, "insert b"]);
    });

    it("prefers a similar payee over a closer date, whichever the bank sends first", () => {
      const nandos = row({ date: "2026-12-12", amount: -2000, description: "Nandos" });
      const gas = bank({ providerTxnId: "gas", date: "2026-12-11", amount: -2000, description: "SHELL C01234" });
      const lunch = bank({
        providerTxnId: "lunch",
        date: "2026-12-13",
        amount: -2000,
        description: "NANDOS VANCOUVER",
      });
      expect(kinds(planPage({ feeds: [feed], added: [gas, lunch], existing: [nandos] }))).toEqual([
        "insert gas",
        `match ${nandos.id}`,
      ]);
      expect(kinds(planPage({ feeds: [feed], added: [lunch, gas], existing: [nandos] }))).toEqual([
        `match ${nandos.id}`,
        "insert gas",
      ]);
      const costco = row({ date: "2026-12-13", amount: -2000, description: "Costco" });
      expect(kinds(planPage({ feeds: [feed], added: [lunch], existing: [costco, nandos] }))).toEqual([
        `match ${nandos.id}`,
      ]);
    });

    it("leaves an entry named something else for the person, unless its payee is remembered", () => {
      const lunch = row({ description: "Lunch", payeeId: "p-lunch" });
      const added = [bank({ providerTxnId: "a" })];
      expect(kinds(planPage({ feeds: [feed], added, existing: [lunch] }))).toEqual(["insert a"]);
      expect(
        kinds(planPage({ feeds: [feed], added, existing: [lunch], givenPayees: new Map([["a", "p-lunch"]]) })),
      ).toEqual([`match ${lunch.id}`]);
      const unnamed = row({ date: "2026-12-12" });
      expect(kinds(planPage({ feeds: [feed], added, existing: [lunch, unnamed] }))).toEqual([`match ${unnamed.id}`]);
    });

    it("matches a settlement, a schedule's or a transfer whatever it's called", () => {
      for (const over of [{ source: "settlement" }, { scheduled: true }, { isTransfer: true }] as const) {
        const expected = row({ description: "Riley", ...over });
        expect(kinds(planPage({ feeds: [feed], added: [bank()], existing: [expected] }))).toEqual([
          `match ${expected.id}`,
        ]);
      }
    });

    it("doesn't hold an entry for a transaction that's already here, or that posts a pending one", () => {
      const entered = row();
      const pending = fromBank("p1", { status: "pending" });
      const actions = planPage({
        feeds: [feed],
        added: [
          bank({ providerTxnId: "a" }),
          bank({ providerTxnId: "posted1", pendingProviderTxnId: "p1" }),
          bank({ providerTxnId: "new" }),
        ],
        existing: [entered, fromBank("a"), pending],
      });
      expect(kinds(actions)).toEqual(["skip duplicate", `post_pending ${pending.id}`, `match ${entered.id}`]);
    });

    it("matches settlements, a pending bank transaction too, but nothing already linked, deleted, in another account or of another amount", () => {
      const settlement = row({ source: "settlement" });
      const actions = planPage({
        feeds: [feed],
        added: [bank({ pending: true })],
        existing: [
          row({ connectionAccountId: "ca-td", externalId: "zz" }),
          row({ deleted: true }),
          row({ accountId: "acc-other" }),
          row({ amount: -1251 }),
          row({ source: "ynab" }),
          settlement,
        ],
      });
      expect(kinds(actions)).toEqual([`match ${settlement.id}`]);
    });
  });

  describe("what a person entered, when the bank's differs from it at first", () => {
    const shop = { description: "Tim Hortons" };

    it("matches by the day of the purchase when the bank posts later, the purchase's day first", () => {
      const entered = row({ ...shop, date: "2026-12-05" });
      const late = bank({ providerTxnId: "a", date: "2026-12-11", authorizedDate: "2026-12-05" });
      expect(kinds(planPage({ feeds: [feed], added: [late], existing: [entered] }))).toEqual([`match ${entered.id}`]);
      expect(
        kinds(planPage({ feeds: [feed], added: [{ ...late, authorizedDate: undefined }], existing: [entered] })),
      ).toEqual(["insert a"]);
      const next = row({ ...shop, date: "2026-12-06" });
      const second = bank({ date: "2026-12-11", authorizedDate: "2026-12-06" });
      expect(kinds(planPage({ feeds: [feed], added: [second, late], existing: [entered, next] }))).toEqual([
        `match ${next.id}`,
        `match ${entered.id}`,
      ]);
    });

    it("moves to the posted transaction when the page removes its pending one without naming it", () => {
      const held = row({ ...shop, connectionAccountId: "ca-td", externalId: "p1", status: "pending" });
      const removed = [{ providerTxnId: "p1" }];
      const plan = (over: Partial<IdentifiedTxn>) =>
        kinds(planPage({ feeds: [feed], added: [bank({ providerTxnId: "q", ...over })], removed, existing: [held] }));
      expect(plan({ date: "2026-12-12" })).toEqual([`match ${held.id}`]);
      expect(plan({ amount: -1 })).toEqual(["insert q", `unmatch ${held.id}`]);
      expect(plan({ pendingProviderTxnId: "p1" })).toEqual([`post_pending ${held.id}`]);
    });

    it.each<[string, Partial<ExistingTxn>]>([
      ["a transfer", { isTransfer: true }],
      ["a settlement", { source: "settlement", description: "Alex" }],
      ["a scheduled one", { scheduled: true, description: "Rent" }],
      ["one from YNAB", { source: "ynab", isTransfer: true }],
    ])("moves %s only to a transaction like the one the page removes", (_, over) => {
      const held = row({
        bankText: "E-TRANSFER 0042",
        connectionAccountId: "ca-td",
        externalId: "p1",
        status: "pending",
        ...over,
      });
      const plan = (description: string) =>
        kinds(
          planPage({
            feeds: [feed],
            added: [bank({ providerTxnId: "q", description })],
            removed: [{ providerTxnId: "p1" }],
            existing: [held],
          }),
        );
      expect(plan("SHELL C01234")).toEqual(["insert q", `unmatch ${held.id}`]);
      expect(plan("E-TRANSFER 0077")).toEqual([
        `match ${held.id}${held.source === "ynab" ? " (previous source)" : ""}`,
      ]);
    });

    it("asks again about one from the bank whose new amount is that of an unmatched entry", () => {
      const pending = fromBank("p1", { status: "pending", amount: -1000 });
      const entered = row({ description: "Lunch", amount: -1250 });
      const posted = bank({ providerTxnId: "q", pendingProviderTxnId: "p1" });
      const review = (existing: ExistingTxn[], txn = posted) =>
        planPage({ feeds: [feed], added: [txn], existing }).some((a) => a.kind === "post_pending" && a.review);
      expect(review([pending, entered])).toBe(true);
      expect(review([pending])).toBe(false);
      expect(review([pending, { ...entered, amount: -1300 }])).toBe(false);
      expect(review([pending, { ...entered, connectionAccountId: "ca-td", externalId: "z" }])).toBe(false);
      expect(review([{ ...pending, isTransfer: true }, entered])).toBe(false);
      // Its amount is the same, so the entry was already offered, or is for something still to come.
      expect(review([{ ...pending, amount: -1250 }, entered])).toBe(false);
      expect(
        planPage({ feeds: [feed], added: [], modified: [bank({ providerTxnId: "p1" })], existing: [pending, entered] }),
      ).toMatchObject([{ kind: "modify", existingId: pending.id, review: true }]);
    });

    it("doesn't ask when another of the page's transactions is the entry", () => {
      const pending = fromBank("p1", { status: "pending", amount: -1000, description: "Shell" });
      const entered = row(shop);
      const actions = planPage({
        feeds: [feed],
        added: [bank({ pendingProviderTxnId: "p1", description: "SHELL" }), bank()],
        existing: [pending, entered],
      });
      expect(kinds(actions)).toEqual([`post_pending ${pending.id}`, `match ${entered.id}`]);
      expect(actions[0]).not.toHaveProperty("review");
    });
  });

  it("matches a reconciled transaction a person entered, and takes one as a file's duplicate", () => {
    const entered = row({ cleared: "reconciled" });
    expect(kinds(planPage({ feeds: [feed], added: [bank()], existing: [entered] }))).toEqual([`match ${entered.id}`]);
    const sent = fromBank("a", { cleared: "reconciled", description: "Tim Hortons" });
    const file: Feed = { ...feed, connectionAccountId: "ca-file", file: true };
    expect(kinds(planPage({ feeds: [file], added: [bank()], existing: [sent] }))).toEqual(["skip duplicate"]);
  });

  describe("a file after an earlier file", () => {
    const file: Feed = { ...feed, connectionAccountId: "ca-file", file: true };
    const earlier = (externalId: string, over: Partial<ExistingTxn> = {}) =>
      row({ source: "file", externalId, connectionAccountId: "ca-file", description: "Tim Hortons", ...over });
    const plan = (id: string, date: string, existing: ExistingTxn[]) =>
      kinds(planPage({ feeds: [file], added: [bank({ providerTxnId: id, date })], existing }));

    it("adds the same purchase on another day", () => {
      expect(plan("derived:b", "2026-12-11", [earlier("derived:a")])).toEqual(["insert derived:b"]);
      expect(plan("ofx:b", "2026-12-11", [earlier("ofx:a")])).toEqual(["insert ofx:b"]);
      expect(plan("ofx:b", "2026-12-11", [earlier("derived:a")])).toEqual(["insert ofx:b"]);
    });

    it("adds one on the same day when the bank gave each its own ID", () => {
      expect(plan("ofx:b", "2026-12-10", [earlier("ofx:a")])).toEqual(["insert ofx:b"]);
    });

    it("says which transaction a row from another day was taken for, and adds it anyway when asked", () => {
      const sent = fromBank("a", { date: "2026-12-04", description: "Tim Hortons" });
      const added = [bank({ providerTxnId: "ofx:b", date: "2026-12-07" })];
      expect(planPage({ feeds: [file], added, existing: [sent] })).toMatchObject([
        { kind: "skip", reason: "duplicate", sameAs: sent.id },
      ]);
      expect(kinds(planPage({ feeds: [{ ...file, anyway: true }], added, existing: [sent] }))).toEqual([
        "insert ofx:b",
      ]);
      const sameDay = planPage({ feeds: [file], added: [bank({ date: "2026-12-04" })], existing: [sent] });
      expect(sameDay).toMatchObject([{ kind: "skip", reason: "duplicate" }]);
      expect(sameDay[0]).not.toHaveProperty("sameAs");
    });

    it("leaves a transaction for the row that has its own day", () => {
      const sent = fromBank("a", { date: "2026-12-07", description: "Tim Hortons" });
      const added = [
        bank({ providerTxnId: "ofx:c", date: "2026-12-08" }),
        bank({ providerTxnId: "ofx:b", date: "2026-12-07" }),
      ];
      expect(kinds(planPage({ feeds: [file], added, existing: [sent] }))).toEqual(["insert ofx:c", "skip duplicate"]);
    });

    it("leaves out one on the same day from another kind of file, or whose text changed", () => {
      expect(plan("ofx:b", "2026-12-10", [earlier("derived:a")])).toEqual(["skip duplicate"]);
      expect(plan("derived:b", "2026-12-10", [earlier("derived:a")])).toEqual(["skip duplicate"]);
    });
  });

  describe("the overlap with a previous source", () => {
    const switched: Feed = { ...feed, hasPreviousSource: true };

    it("matches YNAB's transactions with a similar payee in the first 14 days", () => {
      const ynab = row({ source: "ynab", externalId: "ynab-1", description: "Tim Hortons", date: "2026-11-29" });
      const actions = planPage({ feeds: [switched], added: [bank({ date: "2026-12-02" })], existing: [ynab] });
      expect(kinds(actions)).toEqual([`match ${ynab.id} (previous source)`]);
    });

    it("matches another bank source's transactions", () => {
      const plaid = row({
        source: "bank",
        externalId: "old",
        connectionAccountId: "ca-plaid",
        description: "TIM HORTONS 1234",
      });
      const actions = planPage({ feeds: [switched], added: [bank()], existing: [plaid] });
      expect(kinds(actions)).toEqual([`match ${plaid.id} (previous source)`]);
    });

    it("matches YNAB's at any date, by the bank text YNAB kept, a transfer whatever it says, and a reconciled one", () => {
      const one = (over: Partial<ExistingTxn>) => {
        const ynab = row({ source: "ynab", description: "Subway", date: "2027-03-10", ...over });
        return kinds(
          planPage({ feeds: [feed], added: [bank({ providerTxnId: "a", date: "2027-03-10" })], existing: [ynab] }),
        )[0]!.replace(ynab.id, "it");
      };
      expect(one({})).toBe("insert a");
      expect(one({ description: "Tim Hortons" })).toBe("match it (previous source)");
      expect(one({ description: "Coffee", bankText: "TIM HORTONS #99" })).toBe("match it (previous source)");
      expect(one({ description: null, bankText: "PYMT", isTransfer: true })).toBe("match it (previous source)");
      expect(one({ description: "Tim Hortons", cleared: "reconciled" })).toBe("match it (previous source)");
      expect(one({ description: "Tim Hortons", connectionAccountId: "ca-td", externalId: "z" })).toBe("insert a");
    });

    it("posts a pending transaction matched to a reconciled one in place", () => {
      const held = row({ source: "ynab", cleared: "reconciled", connectionAccountId: "ca-td", externalId: "p1" });
      const actions = planPage({
        feeds: [feed],
        added: [bank({ pendingProviderTxnId: "p1" })],
        removed: [{ providerTxnId: "p1" }],
        existing: [held],
      });
      expect(kinds(actions)).toEqual([`post_pending ${held.id}`]);
    });

    it("doesn't match another bank's with a different payee, after 14 days, or when there was no previous source", () => {
      const old = { source: "bank", connectionAccountId: "ca-plaid", externalId: "old" } as const;
      const ynab = row({ ...old, description: "Subway", date: "2026-12-10" });
      const later = row({ ...old, description: "Tim Hortons", date: "2026-12-15" });
      expect(kinds(planPage({ feeds: [switched], added: [bank({ providerTxnId: "a" })], existing: [ynab] }))).toEqual([
        "insert a",
      ]);
      expect(
        kinds(
          planPage({ feeds: [switched], added: [bank({ providerTxnId: "b", date: "2026-12-15" })], existing: [later] }),
        ),
      ).toEqual(["insert b"]);
      expect(kinds(planPage({ feeds: [feed], added: [bank({ providerTxnId: "c" })], existing: [later] }))).toEqual([
        "insert c",
      ]);
    });

    it("prefers what a person entered", () => {
      const entered = row({ date: "2026-12-12" });
      const ynab = row({ source: "ynab", description: "Tim Hortons" });
      expect(kinds(planPage({ feeds: [switched], added: [bank()], existing: [ynab, entered] }))).toEqual([
        `match ${entered.id}`,
      ]);
    });
  });
});

describe("sameTransactions", () => {
  const at = (id: string, date: string, over = {}) => ({ id, accountId: "a", amount: -500, date, ...over });
  it("offers the closest of the same amount and account within 4 days, each once", () => {
    const same = sameTransactions(
      [at("b1", "2026-12-10"), at("b2", "2026-12-11"), at("b3", "2026-12-20")],
      [
        at("y1", "2026-12-11"),
        at("y2", "2026-12-08"),
        at("y3", "2026-12-10", { amount: -501 }),
        at("y4", "2026-12-10", { accountId: "b" }),
        at("y5", "2026-12-25"),
      ],
    );
    expect(Object.fromEntries(same)).toEqual({ b2: "y1", b1: "y2" });
  });

  it("offers one from up to 6 days before, as banks can post late, but not last week's", () => {
    const offered = (date: string) => sameTransactions([at("b", "2026-12-10")], [at("y", date)]).size === 1;
    expect(["2026-12-03", "2026-12-04", "2026-12-14", "2026-12-15"].map(offered)).toEqual([false, true, true, false]);
  });
});

describe("planPage: modified and removed", () => {
  it("modifies this source's transaction, and ignores ones it doesn't have", () => {
    const existing = fromBank("a");
    const actions = planPage({
      feeds: [feed],
      added: [],
      modified: [bank({ providerTxnId: "a", amount: -1300 }), bank({ providerTxnId: "missing" })],
      existing: [existing],
    });
    expect(kinds(actions)).toEqual([`modify ${existing.id}`, "ignore missing"]);
  });

  it("modifies a reconciled transaction too", () => {
    const existing = fromBank("a", { cleared: "reconciled" });
    const actions = planPage({
      feeds: [feed],
      added: [],
      modified: [bank({ providerTxnId: "a", amount: -1 })],
      existing: [existing],
    });
    expect(kinds(actions)).toEqual([`modify ${existing.id}`]);
  });

  it("changes an insert planned earlier in the page", () => {
    const actions = planPage({
      feeds: [feed],
      added: [bank({ providerTxnId: "a" })],
      modified: [bank({ providerTxnId: "a", amount: -99 })],
      existing: [],
    });
    expect(actions).toMatchObject([{ kind: "insert", txn: { amount: -99 } }]);
  });

  it("removes what the bank created, and keeps what a person entered and transfers, reconciled or not", () => {
    const created = fromBank("a", { status: "pending" });
    const matched = row({ externalId: "b", connectionAccountId: "ca-td" });
    const transfer = fromBank("c", { isTransfer: true });
    const reconciled = fromBank("d", { cleared: "reconciled" });
    const actions = planPage({
      feeds: [feed],
      added: [bank({ providerTxnId: "e" })],
      removed: ["a", "b", "c", "d", "e", "f"].map((providerTxnId) => ({ providerTxnId })),
      existing: [created, matched, transfer, reconciled],
    });
    expect(kinds(actions)).toEqual([
      `remove ${created.id}`,
      `unmatch ${matched.id}`,
      `unmatch ${transfer.id}`,
      `remove ${reconciled.id}`,
      "ignore f",
    ]);
    expect(actions[0]).toMatchObject({ wasPending: true });
  });
});

describe("coverageGaps", () => {
  it("removes pending transactions missing from the covered dates and flags posted ones, reconciled too", () => {
    const pending = fromBank("p", { status: "pending", date: "2026-12-05" });
    const posted = fromBank("q", { date: "2026-12-06" });
    const reconciled = fromBank("t", { date: "2026-12-06", cleared: "reconciled" });
    const sent = fromBank("r", { date: "2026-12-07", status: "pending" });
    const outside = fromBank("s", { date: "2026-11-20", status: "pending" });
    const entered = row({ date: "2026-12-05" });
    const gaps = coverageGaps(
      [feed],
      [{ providerAccountId: "scotia-chq", from: "2026-12-01", to: "2026-12-14" }],
      [bank({ providerTxnId: "r" })],
      [pending, posted, reconciled, sent, outside, entered],
    );
    expect(gaps).toEqual({ removed: [{ providerTxnId: "p" }], flagged: [posted.id, reconciled.id] });
  });
});

describe("linesForAmount", () => {
  it("gives one line the new amount", () => {
    expect(linesForAmount([{ id: "l", amount: -1000 }], -1200)).toEqual({
      lines: [{ id: "l", amount: -1200 }],
      needsReview: false,
    });
  });

  it("puts a split's difference on its largest line and asks for a review", () => {
    expect(
      linesForAmount(
        [
          { id: "a", amount: -300 },
          { id: "b", amount: -700 },
        ],
        -1200,
      ),
    ).toEqual({
      lines: [
        { id: "a", amount: -300 },
        { id: "b", amount: -900 },
      ],
      needsReview: true,
    });
  });

  it("changes nothing when the lines already add up", () => {
    expect(
      linesForAmount(
        [
          { id: "a", amount: -5 },
          { id: "b", amount: -5 },
        ],
        -10,
      ).needsReview,
    ).toBe(false);
  });
});

describe("similarDescriptions", () => {
  it.each([
    ["TIM HORTONS #1234", "Tim Hortons", true],
    ["TIMHORTONS 0042", "Tim Hortons", true],
    ["POS PURCHASE SAVE ON FOODS", "Save-On-Foods", true],
    ["SUBWAY 123", "Tim Hortons", false],
    ["INTERAC PURCHASE 4021", "Tim Hortons", true],
    ["", "Tim Hortons", true],
    ["SHELL C01234", "A&W", false],
    ["A&W #0042 VANCOUVER", "A&W", true],
    ["A & W RESTAURANT", "AW", true],
    ["BP C0123", "BP", true],
    ["SHELL C01234", "7-11", false],
    ["7-11 STORE 33", "7-11", true],
    ["H&M", "A&W", false],
    ["POS PURCHASE 4021", "A&W", true],
    ["POS PURCHASE 12/05", "Tim Hortons", true],
    ["INTERAC PURCHASE - 40", "A&W", true],
    ["POS PURCHASE 7-11", "7-11", true],
  ])("%s and %s: %s", (a, b, alike) => {
    expect(similarDescriptions(a, b)).toBe(alike);
  });
});
