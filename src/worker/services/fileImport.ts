/**
 * File import (product plan §5.6, technical design §9.1): rows the browser read from a bank's CSV, OFX
 * or QFX file, applied to one account like a bank page. Each account that has had a file imported gets
 * a `file` connection with one bank account, so its rows have a source like any bank's: importing the
 * same file again adds nothing, and the account can keep its bank link beside it.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Feed } from "../../domain/bank/apply";
import { csvMappingSchema, FILE_ACCOUNT } from "../../domain/bank/file";
import { bankTxnSchema, MAX_PUSH_TRANSACTIONS } from "../../domain/bank/types";
import { FILE_WAITS } from "../../domain/words";
import * as s from "../../db/schema";
import type { Db } from "../env";
import { bankStart } from "./bankStart";
import { type ApplyResult, applyBankPage } from "./bankSync";
import { conflict, invalid } from "./errors";
import { refuseWhileFollowing } from "./followYnab";
import { accountInPlan, stamp } from "./lookups";
import { newId } from "./write";

export const fileImportSchema = z.object({
  accountId: z.string().min(1).max(64),
  /** At most 1,000 at a time; the browser sends a larger file in parts. */
  transactions: z.array(bankTxnSchema).min(1).max(MAX_PUSH_TRANSACTIONS),
  /** A CSV's columns, remembered for the account's next file. */
  mapping: csvMappingSchema.optional(),
  /** Adds rows an import left out for being like one already in the account (`leftOut`), once a person says they aren't. */
  anyway: z.boolean().optional(),
});
export type FileImportInput = z.infer<typeof fileImportSchema>;

export interface FileImportContext {
  db: Db;
  planId: string;
  userId: string;
  now: number;
}

/** The account's file connection and its one bank account, made the first time. */
async function fileConnection(
  db: Db,
  planId: string,
  account: s.Account,
  now: number,
): Promise<{ connectionId: string; connectionAccountId: string }> {
  const providerItemId = `file:${account.id}`;
  const find = () =>
    db.query.connections.findFirst({
      where: and(eq(s.connections.provider, "file"), eq(s.connections.providerItemId, providerItemId)),
    });
  let connection = await find();
  if (!connection) {
    const id = newId(now);
    await db.batch([
      db
        .insert(s.connections)
        .values({
          id,
          planId,
          provider: "file",
          providerItemId,
          institutionName: "File import",
          status: "ok",
          ...stamp(now),
        })
        .onConflictDoNothing(),
      db
        .insert(s.connectionAccounts)
        .values({
          id: newId(now),
          connectionId: id,
          providerAccountId: FILE_ACCOUNT,
          name: account.name,
          ...stamp(now),
        })
        .onConflictDoNothing(),
    ]);
    connection = await find();
  }
  const bankAccount = connection
    ? await db.query.connectionAccounts.findFirst({
        where: and(
          eq(s.connectionAccounts.connectionId, connection.id),
          eq(s.connectionAccounts.providerAccountId, FILE_ACCOUNT),
        ),
      })
    : undefined;
  if (!connection || !bankAccount)
    throw conflict(
      "file_import_busy",
      "Another import into this account started at the same moment. Import the file again.",
    );
  return { connectionId: connection.id, connectionAccountId: bankAccount.id };
}

/**
 * Applies one part of a file to an account. Its transactions wait to be approved; ones already in the
 * account (from this file, an earlier one, the bank or YNAB) or from before banks take over
 * from YNAB are left out. Each part has Undo.
 */
export async function importFile(ctx: FileImportContext, input: FileImportInput): Promise<ApplyResult> {
  const { db, planId, now } = ctx;
  const plan = await db.query.plans.findFirst({ columns: { id: true, name: true }, where: eq(s.plans.id, planId) });
  if (plan) await refuseWhileFollowing(db, plan, FILE_WAITS);
  const account = await accountInPlan(db, planId, input.accountId);
  if (account.closed)
    throw invalid("account_closed", `${account.name} is closed. Open it again to import a file into it.`);
  if (input.transactions.some((t) => t.providerAccountId !== FILE_ACCOUNT)) {
    throw invalid(
      "file_account",
      `Every transaction in a file import is for the account chosen, written as "${FILE_ACCOUNT}".`,
    );
  }
  const source = await fileConnection(db, planId, account, now);

  const feed: Feed = {
    providerAccountId: FILE_ACCOUNT,
    connectionAccountId: source.connectionAccountId,
    accountId: account.id,
    startDate: (await bankStart(db, planId)) ?? "0000-01-01",
    hasPreviousSource: false,
    file: true,
    anyway: input.anyway ?? false,
  };
  if (input.mapping) {
    await db.update(s.accounts).set({ csvMapping: input.mapping, updatedAt: now }).where(eq(s.accounts.id, account.id));
  }
  // Banks' files hold posted transactions; a pending one would be removed by nothing.
  const added = input.transactions.map((t) => ({ ...t, pending: false, pendingProviderTxnId: undefined }));
  return applyBankPage(
    { db, connectionId: source.connectionId, source: "file", now, userId: ctx.userId, feeds: [feed] },
    { added },
  );
}
