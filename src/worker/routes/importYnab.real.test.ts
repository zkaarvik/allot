/// <reference types="vite/client" />
/**
 * Uploads each real YNAB plan in `private/` into a throwaway plan on local D1 and reports D1's rows
 * written per stage (technical design §10.4), the request count and the time `finish` takes. Then
 * checks the stored totals against the import worked out in memory. Run it with `npm run ynab:check`:
 * `npm test` leaves it out. Skips when there are no files.
 */
import { eq, sql } from "drizzle-orm";
import { parseResponse } from "hono/client";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import * as s from "../../db/schema";
import { planUpdate } from "../../domain/ynab/follow";
import { readFollowState } from "../../domain/ynab/followState";
import { packFigures } from "../../domain/ynab/packFigures";
import { finishBody, uploadRequests } from "../../domain/ynab/batches";
import { readFigures } from "../../domain/ynab/figuresText";
import { mapYnabPlan } from "../../domain/ynab/map";
import { parseYnabExport } from "../../domain/ynab/schema";
import { allotFigures, verifyImport } from "../../domain/ynab/verify";
import { DEFAULT_TIME_ZONE, monthOf, todayIn } from "../../domain/months";
import { DEV_SEED, seedDevData } from "../devSeed";
import { rebuildStatements } from "../services/totals";
import { db, planApi, sendUploadRequest } from "../test/api";

const ynabImport = planApi.import.ynab;
const files = import.meta.glob<string>("../../../private/ynab-*.json", { query: "?raw", import: "default" });

describe.skipIf(Object.keys(files).length === 0)("uploading the real plans", () => {
  for (const [path, load] of Object.entries(files)) {
    it(
      path.split("/").pop() ?? path,
      async () => {
        await seedDevData(db);
        const planId = ulid();
        await db
          .insert(s.plans)
          .values({ id: planId, householdId: DEV_SEED.household.id, name: "Real import", personName: "Sam" });
        const param = { planId };
        // A day's limit would stop it; the ledger starts again before each request instead.
        const newDay = () => db.delete(s.importUsage);

        const parsed = parseYnabExport(await load());
        if (!parsed.ok) throw new Error(parsed.problems.join("\n"));
        const mapped = mapYnabPlan(parsed.plan, { planId, currency: "CAD" });
        if (!mapped.ok) throw new Error(JSON.stringify(mapped.errors));
        const plan = mapped.plan;

        const written: Record<string, number> = {};
        const estimated: Record<string, number> = {};
        const requests = uploadRequests(plan, monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now())));
        const uploadId = ulid();
        await newDay();
        await parseResponse(
          ynabImport.start.$post({
            param,
            json: { uploadId, ynabPlanName: parsed.plan.name, ynabPlanId: parsed.plan.id, total: requests.length },
          }),
        );
        await newDay();
        await parseResponse(ynabImport.clear.$post({ param, json: { uploadId } }));
        let slowest = 0;
        for (const [index, r] of requests.entries()) {
          const sent = performance.now();
          await newDay();
          written[r.path] =
            (written[r.path] ?? 0) +
            (await parseResponse(sendUploadRequest(planId, uploadId, index + 1, r))).rowsWritten;
          slowest = Math.max(slowest, performance.now() - sent);
          estimated[r.path] = (estimated[r.path] ?? 0) + r.writes;
        }
        const started = performance.now();
        await newDay();
        const finish = await parseResponse(
          ynabImport.finish.$post({
            param,
            query: { upload: uploadId, position: String(requests.length + 1) },
            json: finishBody(plan, parsed.serverKnowledge),
          }),
        );
        written.finish = finish.rowsWritten;
        const finishMs = Math.round(performance.now() - started);

        const total = Object.values(written).reduce((a, b) => a + b, 0);
        console.log(
          JSON.stringify({
            file: path.split("/").pop(),
            requests: requests.length + 2,
            counts: finish.counts,
            rowsWritten: written,
            estimated,
            total,
            slowestMs: Math.round(slowest),
            finishMs,
          }),
        );
        // The days the page says it takes come from this estimate.
        const guess = Object.values(estimated).reduce((a, b) => a + b, 0);
        expect(Math.abs(guess - total) / total).toBeLessThan(0.03);
        // The totals worked out in the browser are what the Worker's own rebuild makes.
        expect(await rebuildStatements(db, planId, monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now())))).toEqual([]);

        // The stored totals equal the import worked out in memory, which matches YNAB.
        const ours = allotFigures(plan);
        const stored = new Map(
          (await db.select().from(s.categoryMonths).where(eq(s.categoryMonths.planId, planId))).map((r) => [
            `${r.month}|${r.categoryId}`,
            r,
          ]),
        );
        // Stored totals run to this month; the files run to YNAB's next month too.
        const lastStored = [...stored.values()].reduce((m, r) => (r.month > m ? r.month : m), "");
        const differ = ours.categoryMonths.filter((o) => {
          if (o.month > lastStored) return false;
          const r = stored.get(`${o.month}|${o.categoryId}`);
          return (
            (r?.assigned ?? 0) !== o.assigned ||
            (r?.activity ?? 0) !== o.activity ||
            (r?.available ?? 0) !== o.available
          );
        });
        expect(differ).toEqual([]);

        // The report from D1 finds every figure matching, as the in-memory verification does.
        const { accounts } = await parseResponse(ynabImport.report.$get({ param }));
        const { ynab, allot } = readFigures(await parseResponse(ynabImport.report.figures.$get({ param })));
        const r = verifyImport(ynab, accounts, allot);
        expect(r.differences).toEqual([]);
        expect(r.ok).toBe(true);

        // YNAB's figures are stored packed, well under D1's 2 MB row limit.
        const [kept] = await db
          .select({ size: sql<number>`length(${s.ynabImports.figures})` })
          .from(s.ynabImports)
          .where(eq(s.ynabImports.planId, planId));
        console.log(JSON.stringify({ file: path.split("/").pop(), figuresBytes: kept?.size }));
        expect(kept?.size).toBeLessThan(500_000);
        expect(stored.size).toBeGreaterThan(1_000);

        // Following it (technical design §10.6): nothing to do at first, then a day's worth of changes.
        const currentMonth = monthOf(todayIn(DEFAULT_TIME_ZONE, Date.now()));
        const update = async () => {
          const again = mapYnabPlan(parsed.plan, { planId, currency: "CAD" });
          if (!again.ok) throw new Error(JSON.stringify(again.errors));
          const readAt = performance.now();
          const text = (part: "plan" | "transactions" | "lines") =>
            parseResponse(ynabImport.follow[":part"].$get({ param: { planId, part } }));
          const texts = [await text("plan"), await text("transactions"), await text("lines")] as const;
          const readMs = Math.round(performance.now() - readAt);
          const state = readFollowState(...texts);
          if (!state) throw new Error("The plan changed.");
          const workedOutAt = performance.now();
          const found = planUpdate(again.plan, state, { currentMonth });
          const workOutMs = Math.round(performance.now() - workedOutAt);
          const sentAt = performance.now();
          let rowsWritten = 0;
          for (const [i, step] of found.steps.entries()) {
            const finish =
              i === found.steps.length - 1
                ? {
                    ynabPlanId: parsed.plan.id,
                    ynabPlanName: parsed.plan.name,
                    figures: packFigures(again.plan.ynab),
                    counts: found.counts,
                  }
                : null;
            await newDay();
            rowsWritten += (
              await parseResponse(
                ynabImport.update.$post({ param, json: { revision: state.revision + i, ...step, finish } }),
              )
            ).rowsWritten;
          }
          console.log(
            JSON.stringify({
              file: path.split("/").pop(),
              update: found.counts,
              kept: found.kept.length,
              requests: found.steps.length,
              readBytes: texts.map((t) => t.length),
              readMs,
              workOutMs,
              sendMs: Math.round(performance.now() - sentAt),
              rowsWritten,
            }),
          );
          expect(found.kept).toEqual([]);
          expect(await rebuildStatements(db, planId, currentMonth)).toEqual([]);
          return found.counts;
        };
        expect(await update()).toEqual({ added: 0, changed: 0, removed: 0, other: 0 });
        const plain = parsed.plan.transactions
          .filter(
            (t) =>
              !t.deleted &&
              !t.transfer_account_id &&
              !parsed.plan.subtransactions.some((x) => x.transaction_id === t.id),
          )
          .slice(-60);
        for (const t of plain.slice(0, 5)) t.deleted = true;
        for (const t of plain.slice(5, 20)) t.amount -= 1_000;
        // One from years ago moves every month's money since.
        parsed.plan.transactions.find(
          (t) =>
            !t.deleted &&
            t.category_id === plain.at(-1)!.category_id &&
            !t.transfer_account_id &&
            !parsed.plan.subtransactions.some((x) => x.transaction_id === t.id),
        )!.amount -= 5_000;
        for (const t of plain.slice(20)) parsed.plan.transactions.push({ ...t, id: `new-${t.id}` });
        expect(await update()).toMatchObject({ added: 40, removed: 5 });
        expect(await update()).toEqual({ added: 0, changed: 0, removed: 0, other: 0 });
      },
      600_000,
    );
  }
});
