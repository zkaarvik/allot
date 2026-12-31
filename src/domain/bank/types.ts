/**
 * What every bank source produces (technical design §9.1). Pull providers (Plaid, Fake, SimpleFIN) and
 * push providers (the browser extension, file import) all turn their data into `BankTxn` rows, and one
 * apply pipeline takes them from there. Nothing outside the providers knows which source a transaction
 * came from.
 *
 * These are zod schemas because push batches arrive over the API and file imports are parsed in the
 * browser: both check the same shapes. Money is integer cents, inflow positive (Plaid's sign is flipped
 * by its provider). Dates are `YYYY-MM-DD`.
 */
import { z } from "zod";
import { hashHex } from "../hash";
import { AMOUNT_MAX } from "../limits";

/** A real calendar date, "2026-12-15". */
export const bankDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date like 2026-12-15.")
  .refine((value) => {
    const y = Number(value.slice(0, 4)),
      m = Number(value.slice(5, 7)),
      d = Number(value.slice(8, 10));
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, "Expected a real date.");

/** Integer cents, up to `AMOUNT_MAX` either way. */
const cents = z
  .number()
  .int("Expected whole cents.")
  .refine((n) => Math.abs(n) <= AMOUNT_MAX, "Amount is too large.");

const id = z.string().min(1).max(200);

/** An ISO 4217 code, "CAD". Left out when the source doesn't say; then it's the plan's currency. */
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, "Expected a currency code like CAD.");

export const bankTxnSchema = z
  .object({
    /** The source's own ID. Left out when the source has none; `withProviderTxnIds` derives one. */
    providerTxnId: id.optional(),
    providerAccountId: id,
    date: bankDate,
    authorizedDate: bankDate.optional(),
    amount: cents,
    description: z.string().max(500),
    merchantName: z.string().max(200).optional(),
    pending: z.boolean(),
    /** On a posted transaction: the pending transaction it replaces (§9.2, pending → posted). */
    pendingProviderTxnId: id.optional(),
    /** The source's own category, used only for suggestions. */
    categoryHint: z.string().max(200).optional(),
    /** The currency the amount is in. A transaction in another currency than the plan's is never applied. */
    currency: currencyCode.optional(),
  })
  .refine((t) => !(t.pending && t.pendingProviderTxnId), {
    message: "A pending transaction can't replace another pending one.",
    path: ["pendingProviderTxnId"],
  });
export type BankTxn = z.infer<typeof bankTxnSchema>;

/** A balance as the bank reports it, in cents. Either can be missing; `asOf` is Unix milliseconds. */
export const providerBalanceSchema = z.object({
  providerAccountId: id,
  current: cents.nullable(),
  available: cents.nullable(),
  asOf: z.number().int().nonnegative(),
});
export type ProviderBalance = z.infer<typeof providerBalanceSchema>;

/** Plaid's account types; other sources use the nearest one or leave it out. */
export const providerAccountTypes = ["depository", "credit", "loan", "investment", "other"] as const;

/** An account at the bank, before it's mapped to an Allot account. */
export const providerAccountSchema = z.object({
  providerAccountId: id,
  name: z.string().min(1).max(200),
  /** The last digits the bank shows, "4021". */
  mask: z.string().max(10).optional(),
  type: z.enum(providerAccountTypes).optional(),
  subtype: z.string().max(100).optional(),
  /** The account's currency. One in another currency than the plan's can't feed an Allot account. */
  currency: currencyCode.optional(),
});
export type ProviderAccount = z.infer<typeof providerAccountSchema>;

/** The most transactions one push batch may carry. The extension and file import send larger sets in parts. */
export const MAX_PUSH_TRANSACTIONS = 1000;

/**
 * What a push provider sends (§9.1). There's no list of removed transactions: `coverage` gives the
 * dates the batch fully covers for each account, and a pending transaction from the same source inside
 * that range that's missing from the batch counts as removed.
 */
export const pushBatchSchema = z
  .object({
    provider: z.enum(["extension", "file"]),
    /** e.g. "scotia". */
    institution: z.string().min(1).max(100),
    accounts: z
      .array(
        z.object({
          providerAccountId: id,
          name: z.string().min(1).max(200),
          mask: z.string().max(10).optional(),
          balance: providerBalanceSchema.omit({ providerAccountId: true }).optional(),
        }),
      )
      .min(1)
      .max(50),
    transactions: z.array(bankTxnSchema).max(MAX_PUSH_TRANSACTIONS),
    coverage: z.array(z.object({ providerAccountId: id, from: bankDate, to: bankDate })),
  })
  .superRefine((batch, ctx) => {
    const accountIds = new Set<string>();
    batch.accounts.forEach((a, i) => {
      if (accountIds.has(a.providerAccountId))
        ctx.addIssue({ code: "custom", message: "This account is listed twice.", path: ["accounts", i] });
      accountIds.add(a.providerAccountId);
    });

    const txnIds = new Set<string>();
    batch.transactions.forEach((t, i) => {
      if (!accountIds.has(t.providerAccountId))
        ctx.addIssue({
          code: "custom",
          message: "This transaction's account isn't in the batch.",
          path: ["transactions", i, "providerAccountId"],
        });
      if (t.providerTxnId !== undefined) {
        const key = `${t.providerAccountId}|${t.providerTxnId}`;
        if (txnIds.has(key))
          ctx.addIssue({
            code: "custom",
            message: "This transaction ID is in the batch twice.",
            path: ["transactions", i, "providerTxnId"],
          });
        txnIds.add(key);
      }
    });

    const covered = new Set<string>();
    batch.coverage.forEach((c, i) => {
      if (!accountIds.has(c.providerAccountId))
        ctx.addIssue({
          code: "custom",
          message: "This account isn't in the batch.",
          path: ["coverage", i, "providerAccountId"],
        });
      if (covered.has(c.providerAccountId))
        ctx.addIssue({ code: "custom", message: "This account's coverage is given twice.", path: ["coverage", i] });
      covered.add(c.providerAccountId);
      if (c.from > c.to)
        ctx.addIssue({ code: "custom", message: "Coverage starts after it ends.", path: ["coverage", i, "from"] });
    });
  });
export type PushBatch = z.infer<typeof pushBatchSchema>;

/** Prefix for derived IDs, so they can never equal an ID a source gave. */
export const DERIVED_ID_PREFIX = "derived:";

/**
 * Gives every transaction a `providerTxnId` (§9.1, missing IDs). A source without IDs of its own gets
 * one derived from the account, date, amount, pending or posted, description and which occurrence of
 * those it is that day, so sending the same page again gives the same IDs and adds nothing.
 *
 * The occurrence number is counted in the order given, within the list passed in, so it's only stable
 * when the source always sends whole days in the same order. Push batches do: their coverage is whole
 * days.
 */
export function withProviderTxnIds(transactions: readonly BankTxn[]): (BankTxn & { providerTxnId: string })[] {
  const seen = new Map<string, number>();
  return transactions.map((t) => {
    if (t.providerTxnId !== undefined) return { ...t, providerTxnId: t.providerTxnId };
    const description = t.description.trim().replace(/\s+/g, " ").toLowerCase();
    // Pending is part of the key: a posted transaction must never take the ID of the pending one it
    // replaces, or the pipeline would skip it as already there.
    const key = `${t.providerAccountId}|${t.date}|${t.amount}|${t.pending ? "pending" : "posted"}|${description}`;
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return { ...t, providerTxnId: DERIVED_ID_PREFIX + hashHex(`${key}|${occurrence}`) };
  });
}
