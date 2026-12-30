/**
 * Works stored totals out with the Worker's own code, on this computer (technical design §6.2). A long history
 * takes more CPU time than Cloudflare's free plan gives a request.
 */
import { join } from "node:path";
import { drizzle } from "drizzle-orm/d1";
import { type Read, root, Stop } from "./cf.ts";

interface Engine {
  /** Statements that make a plan's stored totals right, as of now where its household is. None when they are. */
  statementsFor: (d1: unknown, plan: { id: string; timeZone: string }) => Promise<unknown[]>;
}

export async function loadEngine(): Promise<Engine> {
  // Vite loads it because the Worker's imports leave out file extensions, which Node needs.
  const { runnerImport } = await import("vite");
  const load = async <T>(path: string) =>
    (await runnerImport<T>(join(root, path), { configFile: false, root, logLevel: "error" })).module;
  const { rebuildStatements } = await load<{
    rebuildStatements: (db: unknown, planId: string, month: string) => Promise<unknown[]>;
  }>("src/worker/services/totals.ts");
  const { todayIn } = await load<{ todayIn: (timeZone: string, now: number) => string }>("src/domain/months.ts");
  return {
    statementsFor: (d1, plan) =>
      rebuildStatements(
        drizzle(d1 as Parameters<typeof drizzle>[0]),
        plan.id,
        todayIn(plan.timeZone, Date.now()).slice(0, 7),
      ),
  };
}

/**
 * Plans whose stored "Needs a category" isn't what their lines add up to, which a release that changes what counts
 * there leaves behind. Going from each plan to its lines with no category reads only those. A plan that's still
 * being imported is left alone: the import stores its totals.
 */
const OUT_OF_DATE = `
  SELECT DISTINCT n.plan_id AS id, h.time_zone AS timeZone, coalesce(r.revision, 0) AS revision
  FROM (
    SELECT p.id AS plan_id, l.month, sum(l.amount) AS amount, count(DISTINCT t.id) AS transactions
    FROM plans p
    CROSS JOIN transaction_lines l ON l.plan_id = p.id AND l.category_id IS NULL
    CROSS JOIN transactions t ON t.id = l.transaction_id
    CROSS JOIN accounts a ON a.id = t.account_id
    LEFT JOIN transactions o ON o.id = t.transfer_transaction_id
    LEFT JOIN accounts oa ON oa.id = o.account_id
    WHERE t.deleted_at IS NULL AND a.on_budget = 1 AND coalesce(oa.on_budget, 0) = 0
    GROUP BY p.id, l.month
  ) n
  JOIN plans ON plans.id = n.plan_id
  JOIN households h ON h.id = plans.household_id
  LEFT JOIN plan_months m ON m.plan_id = n.plan_id AND m.month = n.month
  LEFT JOIN (SELECT plan_id, max(revision) AS revision FROM plan_revisions GROUP BY plan_id) r ON r.plan_id = n.plan_id
  WHERE (m.month IS NULL OR m.uncategorised <> n.amount OR m.uncategorised_count <> n.transactions)
    AND NOT EXISTS (SELECT 1 FROM ynab_uploads u WHERE u.plan_id = n.plan_id)`;

interface OutOfDate {
  id: string;
  timeZone: string;
  revision: number;
}

/** Someone can change a plan between reading and storing, and then it's worked out again. */
const TRIES = 4;

/** Works out again the totals of every plan in a database on Cloudflare that are out of date. Answers how many were. */
export async function updateTotals(
  read: Read,
  databaseId: string,
  engine: () => Promise<Engine> = loadEngine,
): Promise<number> {
  const query = (batch: Statement[]) =>
    read(["d1", "query", databaseId, "--body", JSON.stringify({ batch })]) as { results: Record<string, unknown>[] }[];
  const outOfDate = () => (query([{ sql: OUT_OF_DATE, params: [] }])[0]?.results ?? []) as unknown as OutOfDate[];

  const fixed = new Set<string>();
  let plans = outOfDate();
  if (plans.length === 0) return 0;
  const { statementsFor } = await engine();
  for (let tried = 1; plans.length > 0; tried++) {
    if (tried > TRIES) throw new Stop("Some plans' totals still aren't right.");
    for (const plan of plans) {
      const statements = (await statementsFor(asD1(query), plan)) as { toSQL: () => Statement }[];
      // The plan's next revision, claimed first as any write does (`runWrite`): if someone changed the plan since it
      // was read, this fails and nothing is stored.
      const claim = `INSERT INTO plan_revisions (plan_id, revision, created_at) VALUES (?, ${plan.revision + 1}, ${Date.now()})`;
      const older = `DELETE FROM plan_revisions WHERE plan_id = ? AND revision <= ${plan.revision}`;
      try {
        query([
          { sql: claim, params: [plan.id] },
          { sql: older, params: [plan.id] },
          ...statements.map((s) => s.toSQL()).map(({ sql, params }) => ({ sql, params })),
        ]);
        fixed.add(plan.id);
      } catch (error) {
        if (!(error instanceof Error && error.message.includes("plan_revisions"))) throw error;
      }
    }
    plans = outOfDate();
  }
  return fixed.size;
}

interface Statement {
  sql: string;
  params: unknown[];
}

/** As much of D1's interface as reading the totals uses, over requests to Cloudflare. */
function asD1(query: (batch: Statement[]) => { results: Record<string, unknown>[] }[]) {
  const statement = (sql: string, params: unknown[] = []) => ({
    sql,
    params,
    bind: (...bound: unknown[]) => statement(sql, bound),
    all: async () => query([{ sql, params }])[0],
  });
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: Statement[]) => query(statements.map(({ sql, params }) => ({ sql, params }))),
  };
}
