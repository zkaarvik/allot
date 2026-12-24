/**
 * Saves a YNAB plan as JSON for the import (technical design §10.1).
 *
 * Usage:
 *   YNAB_TOKEN=… npm run ynab:export                 lists your plans
 *   YNAB_TOKEN=… npm run ynab:export -- <plan> […]   saves each plan (its ID or exact name)
 *
 * Each plan is one request to `GET /v1/plans/{plan_id}`, saved as YNAB sent it to
 * `private/ynab-<plan>-<date>.json` (git-ignored). The token is read from the environment only
 * and is never written anywhere. YNAB allows 200 requests an hour.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const API = "https://api.ynab.com/v1";
const OUTPUT_DIR = "private";

type PlanSummary = { id: string; name: string; last_modified_on?: string | null };

const token = process.env.YNAB_TOKEN;
if (!token) {
  console.error("Set YNAB_TOKEN to a YNAB personal access token (YNAB: Account settings, Developer settings).");
  process.exit(1);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Waits before each retry of a YNAB server error (5xx). Each try counts against the hourly limit. */
const RETRY_DELAYS_MS = [5_000, 20_000];

function errorDetail(body: string) {
  try {
    const error = (JSON.parse(body) as { error?: { name?: string; detail?: string } }).error;
    if (error) return `${error.name ?? ""}: ${error.detail ?? ""}`;
  } catch {
    // Not JSON: YNAB's error pages are HTML, so show their title.
  }
  const title = /<title>([^<]*)<\/title>/i.exec(body)?.[1]?.trim();
  return title ?? body.slice(0, 200);
}

async function get(path: string): Promise<{ body: string; json: unknown }> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5 * 60_000),
    });
    const body = await response.text();
    const limit = response.headers.get("x-rate-limit");
    if (limit) console.log(`Requests used this hour: ${limit}`);
    if (response.ok) return { body, json: JSON.parse(body) };

    const message = `YNAB answered ${response.status} for ${path}. ${errorDetail(body)}`;
    const delay = RETRY_DELAYS_MS[attempt];
    if (response.status < 500 || delay === undefined) throw new Error(message);
    console.log(`${message} Trying again in ${delay / 1000} seconds.`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

async function listPlans(): Promise<PlanSummary[]> {
  const { json } = await get("/plans");
  return (json as { data: { plans: PlanSummary[] } }).data.plans;
}

function slug(name: string) {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "plan"
  );
}

function localDate() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

async function exportPlan(plan: PlanSummary) {
  console.log(`Saving ${plan.name === plan.id ? `plan ${plan.id}` : `"${plan.name}"`}…`);
  const { body, json } = await get(`/plans/${encodeURIComponent(plan.id)}`);
  const data = (json as { data?: { plan?: Record<string, unknown>; server_knowledge?: number } }).data;
  if (!data?.plan) throw new Error(`The answer for "${plan.name}" has no data.plan.`);

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const name = typeof data.plan.name === "string" ? data.plan.name : plan.name;
  const path = join(OUTPUT_DIR, `ynab-${slug(name)}-${localDate()}.json`);
  writeFileSync(path, body);

  const counts = Object.entries(data.plan)
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    .map(([key, rows]) => `  ${key}: ${rows.length.toLocaleString("en-CA")}`);
  console.log(
    `Saved ${path} (${(body.length / 1024 / 1024).toFixed(1)} MB, server knowledge ${data.server_knowledge}).`,
  );
  console.log(counts.join("\n"));
}

const wanted = process.argv.slice(2);
try {
  if (wanted.length === 0) {
    console.log("Your YNAB plans (name a plan's ID or exact name to save it):");
    for (const plan of await listPlans()) console.log(`  ${plan.id}  ${plan.name}`);
    process.exit(0);
  }

  // IDs are used as given, so only names need the plan list.
  const plans = wanted.every((want) => UUID.test(want)) ? [] : await listPlans();
  const chosen = wanted.map((want) => {
    const plan =
      plans.find((p) => p.id === want) ??
      plans.find((p) => p.name === want) ??
      (UUID.test(want) ? { id: want, name: want } : undefined);
    if (!plan) throw new Error(`No plan has the ID or name "${want}". Run without a plan to list them.`);
    return plan;
  });
  for (const plan of chosen) await exportPlan(plan);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
