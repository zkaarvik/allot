import { describe, expect, it } from "vitest";
import { type BankTxn, DERIVED_ID_PREFIX, bankTxnSchema, pushBatchSchema, withProviderTxnIds } from "./types";

const txn = (over: Partial<BankTxn> = {}): BankTxn => ({
  providerAccountId: "chq",
  date: "2026-12-14",
  amount: -1250,
  description: "TIM HORTONS #1234",
  pending: false,
  ...over,
});

const batch = (over: Record<string, unknown> = {}) => ({
  provider: "extension",
  institution: "scotia",
  accounts: [{ providerAccountId: "chq", name: "Scotiabank Chequing", mask: "4021" }],
  transactions: [txn({ providerTxnId: "a" })],
  coverage: [{ providerAccountId: "chq", from: "2026-12-01", to: "2026-12-14" }],
  ...over,
});

const issues = (value: unknown) => {
  const result = pushBatchSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};

describe("bankTxnSchema", () => {
  it("refuses dates that aren't real, and fractions of a cent", () => {
    expect(bankTxnSchema.safeParse(txn({ date: "2026-02-30" })).success).toBe(false);
    expect(bankTxnSchema.safeParse(txn({ date: "2026-12-1" })).success).toBe(false);
    expect(bankTxnSchema.safeParse(txn({ amount: 12.5 })).success).toBe(false);
  });

  it("refuses a pending transaction that says it replaces another", () => {
    const result = bankTxnSchema.safeParse(txn({ pending: true, pendingProviderTxnId: "p1" }));
    expect(result.success).toBe(false);
    expect(bankTxnSchema.safeParse(txn({ pending: false, pendingProviderTxnId: "p1" })).success).toBe(true);
  });
});

describe("pushBatchSchema", () => {
  it("accepts a whole batch", () => {
    expect(issues(batch())).toEqual([]);
  });

  it("names transactions and coverage for accounts that aren't in the batch", () => {
    expect(
      issues(
        batch({
          transactions: [txn({ providerAccountId: "visa" })],
          coverage: [{ providerAccountId: "visa", from: "2026-12-01", to: "2026-12-14" }],
        }),
      ),
    ).toEqual([
      "transactions.0.providerAccountId: This transaction's account isn't in the batch.",
      "coverage.0.providerAccountId: This account isn't in the batch.",
    ]);
  });

  it("refuses an account listed twice, an ID twice in one account and coverage backwards", () => {
    const chq = { providerAccountId: "chq", name: "Scotiabank Chequing" };
    expect(
      issues(
        batch({
          accounts: [chq, chq],
          transactions: [txn({ providerTxnId: "a" }), txn({ providerTxnId: "a" })],
          coverage: [{ providerAccountId: "chq", from: "2026-12-14", to: "2026-12-01" }],
        }),
      ),
    ).toEqual([
      "accounts.1: This account is listed twice.",
      "transactions.1.providerTxnId: This transaction ID is in the batch twice.",
      "coverage.0.from: Coverage starts after it ends.",
    ]);
  });

  it("allows the same ID in two accounts", () => {
    expect(
      issues(
        batch({
          accounts: [
            { providerAccountId: "chq", name: "Scotiabank Chequing" },
            { providerAccountId: "visa", name: "Scotiabank Visa" },
          ],
          transactions: [txn({ providerTxnId: "a" }), txn({ providerTxnId: "a", providerAccountId: "visa" })],
        }),
      ),
    ).toEqual([]);
  });
});

describe("withProviderTxnIds", () => {
  const ids = (list: BankTxn[]) => withProviderTxnIds(list).map((t) => t.providerTxnId);

  it("keeps IDs the source gave", () => {
    expect(ids([txn({ providerTxnId: "bank-1" })])).toEqual(["bank-1"]);
  });

  it("derives the same IDs when the same day is sent again", () => {
    const day = [txn(), txn({ amount: -500, description: "SUBWAY" })];
    expect(ids(day)).toEqual(ids(day));
    expect(ids(day).every((id) => id.startsWith(DERIVED_ID_PREFIX))).toBe(true);
  });

  it("tells apart two identical purchases on one day", () => {
    const [first, second] = ids([txn(), txn()]);
    expect(first).not.toBe(second);
  });

  it("ignores spacing and case in the description", () => {
    expect(ids([txn({ description: "Tim  Hortons #1234 " })])).toEqual(
      ids([txn({ description: "TIM HORTONS #1234" })]),
    );
  });

  it("gives a posted transaction a different ID from the pending one it replaces", () => {
    expect(ids([txn({ pending: true })])).not.toEqual(ids([txn({ pending: false })]));
  });
});
