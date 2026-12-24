import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { guessMapping, parseCsv, readCsv } from "../../domain/bank/file";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { approvals } from "../queries/approvals";
import { applyBankPage } from "./bankSync";
import { createTransaction } from "./transactions";
import { importFile } from "./fileImport";
import { createRule } from "./rules";
import { undoActivity } from "./undo";
import { db, expectConsistent, NOW, setup, TODAY, txn } from "../test/bankPlan";

const csv = (...lines: string[]) => {
  const rows = parseCsv(lines.join("\n"));
  const mapping = guessMapping(rows, "CAD")!;
  return { rows, mapping, transactions: readCsv(rows, mapping, "CAD").transactions };
};

describe("file import", () => {
  it("adds a file's transactions to approve, remembers the columns, and adds nothing the second time", async () => {
    const { ctx, planId, visa } = await setup();
    const fileCtx = { db, planId, userId: ctx.user.id, now: NOW };
    const file = csv(
      "Date,Description,Amount",
      "12/03/2026,AMAZON.CA*2K4J81,-28.26",
      "12/04/2026,STARBUCKS #4412 VANCOUVER BC,-6.15",
      "12/04/2026,STARBUCKS #4412 VANCOUVER BC,-6.15",
    );
    const first = await importFile(fileCtx, {
      accountId: visa,
      transactions: file.transactions,
      mapping: file.mapping,
    });
    expect(first).toMatchObject({ inserted: 3, duplicates: 0 });
    const waiting = await approvals(db, planId, { today: TODAY, accountId: visa });
    expect(waiting.transactions.map((t) => t.payee).sort()).toEqual(["Amazon.ca", "Starbucks", "Starbucks"]);
    expect((await db.query.accounts.findFirst({ where: eq(s.accounts.id, visa) }))?.csvMapping).toEqual(file.mapping);

    const again = await importFile(fileCtx, { accountId: visa, transactions: file.transactions });
    expect(again).toMatchObject({ inserted: 0, duplicates: 3, activityId: null });
    await expectConsistent(planId);

    // It's not a bank link, and it can be undone.
    await undoActivity({ db, user: ctx.user, now: NOW }, first.activityId!);
    expect(await approvals(db, planId, { today: TODAY, accountId: visa })).toMatchObject({ total: 0 });
    await expectConsistent(planId);
  });

  it("adds every fare from files for one week and the next", async () => {
    const { ctx, planId, visa } = await setup();
    const fileCtx = { db, planId, userId: ctx.user.id, now: NOW };
    const fares = (...days: string[]) =>
      csv("Date,Description,Amount", ...days.map((d) => `12/${d}/2026,COMPASS CARD VANCOUVER,-3.35`)).transactions;
    expect(await importFile(fileCtx, { accountId: visa, transactions: fares("01", "02", "03", "04") })).toMatchObject({
      inserted: 4,
    });
    expect(await importFile(fileCtx, { accountId: visa, transactions: fares("04", "07", "08", "09") })).toMatchObject({
      inserted: 3,
      duplicates: 1,
    });
    await expectConsistent(planId);
  });

  it("names a row it took for the bank's from another day, and adds it when asked", async () => {
    const { ctx, planId, chequing, sync } = await setup();
    const fileCtx = { db, planId, userId: ctx.user.id, now: NOW };
    await applyBankPage(sync, {
      added: [
        txn("bank-1", { date: "2026-12-04", amount: -335, description: "COMPASS CARD", merchantName: "Compass Card" }),
      ],
      nextCursor: "c1",
    });
    const { transactions } = csv(
      "Date,Description,Amount",
      "12/07/2026,COMPASS CARD VANCOUVER,-3.35",
      "12/08/2026,COMPASS CARD VANCOUVER,-3.35",
    );
    const first = await importFile(fileCtx, { accountId: chequing, transactions });
    expect(first).toMatchObject({
      inserted: 1,
      duplicates: 1,
      leftOut: [{ providerTxnId: transactions[0]!.providerTxnId, date: "2026-12-04", payee: "Compass Card" }],
    });

    const row = [transactions[0]!];
    expect(await importFile(fileCtx, { accountId: chequing, transactions: row, anyway: true })).toMatchObject({
      inserted: 1,
      leftOut: [],
    });
    // Known by its ID from then on.
    expect(await importFile(fileCtx, { accountId: chequing, transactions: row, anyway: true })).toMatchObject({
      inserted: 0,
      duplicates: 1,
      leftOut: [],
    });
    await expectConsistent(planId);
  });

  it("matches what was entered by hand, uses rules, and skips what the bank already sent", async () => {
    const { ctx, planId, chequing, groceries, dining, sync } = await setup();
    const fileCtx = { db, planId, userId: ctx.user.id, now: NOW };
    await createRule(ctx, { match: "contains", pattern: "starbucks", categoryId: dining });
    await createTransaction(ctx, {
      accountId: chequing,
      date: "2026-12-05",
      payee: "Landlord",
      lines: [{ categoryId: groceries, amount: cents(-150_000) }],
    });
    await applyBankPage(sync, {
      added: [txn("bank-1", { date: "2026-12-10", description: "SAVE ON FOODS #912" })],
      nextCursor: "c1",
    });

    // TD's columns: date, description, money out, money in, balance. With only money out, the person picks the columns.
    const rows = parseCsv(
      [
        "12/06/2026,E-TRANSFER SENT LANDLORD,1500.00,,3500.00",
        "12/11/2026,SAVE ON FOODS #912 NEW WESTMINSTER,42.17,,3457.83",
        "12/12/2026,STARBUCKS #4412 VANCOUVER BC,6.15,,3451.68",
      ].join("\n"),
    );
    const mapping = { ...guessMapping(rows, "CAD")!, amount: { kind: "two" as const, out: 2, in: 3 } };
    const result = await importFile(fileCtx, {
      accountId: chequing,
      transactions: readCsv(rows, mapping, "CAD").transactions,
      mapping,
    });
    expect(result).toMatchObject({ matched: 1, duplicates: 1, inserted: 1 });
    const waiting = await approvals(db, planId, { today: TODAY, accountId: chequing });
    const starbucks = waiting.transactions.find((t) => t.payee === "Starbucks")!;
    expect(starbucks.lines[0]?.categoryId).toBe(dining);
    await expectConsistent(planId);

    // Later, the bank sends the Starbucks one too: it takes over the file's row instead of adding another.
    const later = await applyBankPage(sync, {
      added: [
        txn("bank-2", { date: "2026-12-12", amount: -615, description: "STARBUCKS #4412", merchantName: "Starbucks" }),
      ],
      nextCursor: "c2",
    });
    expect(later).toMatchObject({ matched: 1, inserted: 0 });
    await expectConsistent(planId);
  });

  it("refuses rows for another account and a closed account", async () => {
    const { ctx, planId, chequing } = await setup();
    const fileCtx = { db, planId, userId: ctx.user.id, now: NOW };
    await expect(importFile(fileCtx, { accountId: chequing, transactions: [txn("x")] })).rejects.toMatchObject({
      code: "file_account",
    });
    await expect(
      importFile(fileCtx, { accountId: "nope", transactions: csv("12/06/2026,X,1.00,,").transactions }),
    ).rejects.toMatchObject({ code: "account_not_found" });
  });

  it("refuses a file while the plan follows YNAB, and takes it once that has stopped", async () => {
    const { ctx, planId, visa } = await setup();
    const fileCtx = { db, planId, userId: ctx.user.id, now: NOW };
    const input = {
      accountId: visa,
      transactions: csv("Date,Description,Amount", "12/18/2026,STARBUCKS #4412,-6.15").transactions,
    };
    await db
      .insert(s.ynabImports)
      .values({ planId, ynabPlanName: "Y", ynabPlanId: "y", figures: "{}", importedAt: NOW, importedBy: ctx.user.id });
    await expect(importFile(fileCtx, input)).rejects.toMatchObject({ code: "following_ynab" });
    await db
      .update(s.ynabImports)
      .set({ acceptedAt: NOW, acceptedBy: ctx.user.id, cutOverDate: "2026-12-15" })
      .where(eq(s.ynabImports.planId, planId));
    expect(await importFile(fileCtx, input)).toMatchObject({ inserted: 1 });
  });
});
