/**
 * Reads plans from YNAB in the browser, with the person's own access token (technical design §10.1). The
 * token goes only to YNAB: it's kept in memory while the page is open, and never reaches Allot's server.
 */
const API = "https://api.ynab.com/v1";

export interface YnabPlanSummary {
  id: string;
  name: string;
  lastModified: string | null;
}

/** What went wrong, in words to show. */
export class YnabError extends Error {
  constructor(
    message: string,
    /** YNAB didn't take the token, so another one is needed. */
    readonly needsToken = false,
  ) {
    super(message);
  }
}

/** YNAB's reasons for a 403 (api.ynab.com, "Errors"), which trying again doesn't change. */
const REFUSED: Record<string, string> = {
  subscription_lapsed:
    "Your YNAB subscription has ended, so YNAB won't share your plan. Renew it, or use a file you saved earlier.",
  trial_expired:
    "Your YNAB trial has ended, so YNAB won't share your plan. Subscribe, or use a file you saved earlier.",
  email_unconfirmed: "YNAB needs you to confirm your email address first. Look for its email, then try again.",
  data_limit_reached: "YNAB says this asks for too much data at once. Try again later.",
};

function refused(body: string): YnabError {
  let name = "";
  try {
    name = (JSON.parse(body) as { error?: { name?: string } }).error?.name ?? "";
  } catch {
    // Not YNAB's usual answer: the general words do.
  }
  if (name === "unauthorized_scope")
    return new YnabError("That token isn't allowed to read your plans. Create a new one in YNAB.", true);
  return new YnabError(
    REFUSED[name] ?? "YNAB refused to share your plans. Check that you can open them in YNAB, then try again.",
  );
}

async function get(path: string, token: string): Promise<string> {
  let response: Response;
  try {
    // A long history can take YNAB a minute or two to put together.
    response = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5 * 60_000),
    });
  } catch {
    throw new YnabError("Allot couldn't reach YNAB. Check your connection, then try again.");
  }
  if (response.ok) return response.text();
  if (response.status === 401)
    throw new YnabError("YNAB didn't accept that token. Copy it again, or create a new one.", true);
  if (response.status === 403) throw refused(await response.text());
  if (response.status === 404) throw new YnabError("YNAB doesn't have that plan any more.");
  if (response.status === 429)
    throw new YnabError("YNAB allows 200 requests an hour, and this token has used them. Try again in an hour.");
  throw new YnabError(`YNAB answered with an error (${response.status}). Try again in a few minutes.`);
}

/** The token's plans, the last changed first. */
export async function ynabPlans(token: string): Promise<YnabPlanSummary[]> {
  const { data } = JSON.parse(await get("/plans", token)) as {
    data: { plans: { id: string; name: string; last_modified_on?: string | null }[] };
  };
  return data.plans
    .map((p) => ({ id: p.id, name: p.name, lastModified: p.last_modified_on ?? null }))
    .sort((a, b) => (b.lastModified ?? "").localeCompare(a.lastModified ?? ""));
}

/** A whole plan, as YNAB sends it: what `parseYnabExport` reads. */
export function ynabPlanText(token: string, planId: string): Promise<string> {
  return get(`/plans/${encodeURIComponent(planId)}`, token);
}
