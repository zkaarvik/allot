/** The migration that drops the payee rules, on the changes that mention them. */
import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { cents } from "../../domain/money";
import * as s from "../../db/schema";
import { db, expectConsistent, setup } from "../test/bankPlan";
import { deleteCategory } from "./categories";
import { createTransaction } from "./transactions";
import { undoActivity } from "./undo";

it("leaves a merge that moved a rule undoable, and a change to a rule not", async () => {
  const { ctx, planId, chequing, groceries, dining } = await setup();
  const spent = await createTransaction(ctx, {
    accountId: chequing,
    date: "2026-12-02",
    payee: "Earls",
    lines: [{ categoryId: dining, amount: cents(-1000) }],
  });
  const merged = await deleteCategory(ctx, dining, { moveTo: groceries, merge: true });
  // As it was logged while there were rules.
  const rule = '{"table":"payee_rules","before":{"id":"r"},"after":{"id":"r"}}';
  await db
    .update(s.activityLog)
    .set({ undo: sql`json_insert(${s.activityLog.undo}, '$.changes[#]', json(${rule}))` })
    .where(eq(s.activityLog.id, merged.activityId));
  await db
    .update(s.activityLog)
    .set({ action: "rule.create", undo: sql`json(${`{"changes":[${rule}]}`})` })
    .where(eq(s.activityLog.id, spent.activityId));

  const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0004"))!;
  for (const query of migration.queries.filter((q) => q.includes("UPDATE"))) await env.DB.prepare(query).run();

  await expect(undoActivity(ctx, spent.activityId)).rejects.toMatchObject({ code: "not_undoable" });
  await undoActivity(ctx, merged.activityId);
  const [line] = await db.select().from(s.transactionLines).where(eq(s.transactionLines.transactionId, spent.value.id));
  expect(line!.categoryId).toBe(dining);
  await expectConsistent(planId);
});
