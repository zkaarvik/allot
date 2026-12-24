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

/** How far reading a plan is. YNAB doesn't say how big its answer is, so there's no share of it to give. */
export type ReadProgress =
  /** YNAB hasn't answered yet: it puts a whole plan together before it sends any of it. */
  { stage: "waiting" } | { stage: "downloading"; bytes: number } | { stage: "checking" };

/** Without a word from YNAB. A long history can take it a minute or two to put together. */
export const GIVE_UP_AFTER_MS = 5 * 60_000;

interface ReadOptions {
  /** Aborted when the person cancels: the read then throws the signal's own reason. */
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: ReadProgress) => void) | undefined;
}

async function get(path: string, token: string, { signal, onProgress }: ReadOptions = {}): Promise<string> {
  const silence = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => silence.abort(), GIVE_UP_AFTER_MS);
  };
  heard();
  onProgress?.({ stage: "waiting" });
  try {
    const response = await fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, silence.signal]) : silence.signal,
    });
    if (!response.ok) throw await problemOf(response);
    if (!response.body) return await response.text();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      heard();
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
      onProgress?.({ stage: "downloading", bytes });
    }
  } catch (error) {
    if (error instanceof YnabError) throw error;
    signal?.throwIfAborted();
    if (silence.signal.aborted)
      throw new YnabError(
        `YNAB took too long: Allot heard nothing for ${GIVE_UP_AFTER_MS / 60_000} minutes. Try again, or try later if YNAB is busy.`,
      );
    throw new YnabError("Allot couldn't reach YNAB. Check your connection, then try again.");
  } finally {
    clearTimeout(timer);
  }
}

async function problemOf(response: Response): Promise<YnabError> {
  if (response.status === 401)
    return new YnabError("YNAB didn't accept that token. Copy it again, or create a new one.", true);
  if (response.status === 403) return refused(await response.text());
  if (response.status === 404) return new YnabError("YNAB doesn't have that plan any more.");
  if (response.status === 429)
    return new YnabError("YNAB allows 200 requests an hour, and this token has used them. Try again in an hour.");
  return new YnabError(`YNAB answered with an error (${response.status}). Try again in a few minutes.`);
}

/** The token's plans, the last changed first. */
export async function ynabPlans(token: string, options?: ReadOptions): Promise<YnabPlanSummary[]> {
  const { data } = JSON.parse(await get("/plans", token, options)) as {
    data: { plans: { id: string; name: string; last_modified_on?: string | null }[] };
  };
  return data.plans
    .map((p) => ({ id: p.id, name: p.name, lastModified: p.last_modified_on ?? null }))
    .sort((a, b) => (b.lastModified ?? "").localeCompare(a.lastModified ?? ""));
}

/** A whole plan, as YNAB sends it: what `parseYnabExport` reads. */
export function ynabPlanText(token: string, planId: string, options?: ReadOptions): Promise<string> {
  return get(`/plans/${encodeURIComponent(planId)}`, token, options);
}
