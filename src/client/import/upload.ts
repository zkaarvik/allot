/**
 * Sends an import to the Worker (technical design §10.2, §10.4): clears the plan, then each request, then
 * `finish`. The Worker keeps the place and answers what to send next, so sending one twice does no harm
 * and an upload that stopped carries on from what's stored.
 */
import type { UploadRequest } from "../../domain/ynab/batches";
import { ApiError, call, SERVER_STOPPED } from "../lib/api";
import { planApi } from "../lib/plan";
import type { SavedUpload } from "./savedUpload";

const ynab = planApi.import.ynab;

export const importStatusQuery = (planId: string) => ({
  queryKey: ["plan", planId, "import", "status"] as const,
  queryFn: () => call(ynab.$get({ param: { planId } })),
});

/** An upload with nothing to send only empties the plan, to end an import (`start` in worker/services/importYnab.ts). */
export const onlyClears = (upload: { total: number }) => upload.total === 0;

export interface UploadProgress {
  /** Database rows, about, for the progress bar. */
  done: number;
  total: number;
  stage: UploadRequest["path"] | "clear" | "finish";
  transactions: { done: number; total: number };
}

/** The day's rows are used up: carry on after `resumesAt` (Unix milliseconds). */
export class UploadPaused extends Error {
  /** `ownLimit`: Allot's own limit, which can be turned off. Otherwise Cloudflare refused. */
  constructor(
    readonly resumesAt: number,
    readonly ownLimit: boolean,
  ) {
    super("The import is waiting for the next day.");
  }
}

/** Another import took this one's place, or the plan was cleared. */
export const isReplaced = (error: unknown) => error instanceof ApiError && error.code === "import_replaced";

/**
 * Whether sending the same requests again could work. The Worker refusing what's in one (422) can't change:
 * the import has to start over.
 */
export const canCarryOn = (error: unknown) =>
  !isReplaced(error) && !(error instanceof ApiError && error.status === 422);

const RETRIES = 3;

async function withRetries<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (error instanceof ApiError && (error.code === "import_paused" || error.code === "daily_limit")) {
        throw new UploadPaused((error.details as { resumesAt: number }).resumesAt, error.code === "import_paused");
      }
      // A dropped connection answers "network" once, then "offline" without sending until a check gets through.
      const retryable =
        error instanceof ApiError &&
        (error.code === "network" || error.code === "offline" || error.code === SERVER_STOPPED);
      if (!retryable || attempt >= RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
}

function sendRequest(planId: string, uploadId: string, position: number, request: UploadRequest) {
  // Each path's body is built for that path's input (domain/ynab/batches.ts); the Worker checks it.
  const input = {
    param: { planId },
    query: { upload: uploadId, position: String(position) },
    json: request.body as never,
  };
  switch (request.path) {
    case "accounts":
      return call(ynab.accounts.$post(input));
    case "categories":
      return call(ynab.categories.$post(input));
    case "payees":
      return call(ynab.payees.$post(input));
    case "transactions":
      return call(ynab.transactions.$post(input));
    case "scheduled":
      return call(ynab.scheduled.$post(input));
    case "assignments":
      return call(ynab.assignments.$post(input));
    case "totals":
      return call(ynab.totals.$post(input));
  }
}

export interface StartOptions {
  replaceOwnData: boolean;
  /** The plan's currency the YNAB plan was mapped in; the Worker refuses if the plan's has changed. */
  currency: string;
}

/** Tells the Worker the import begins. After this, the plan waits for it to finish. */
export function startUpload(planId: string, upload: SavedUpload, options: Partial<StartOptions> = {}) {
  const json = {
    uploadId: upload.uploadId,
    ynabPlanName: upload.ynabPlanName,
    ...(upload.ynabPlanId ? { ynabPlanId: upload.ynabPlanId } : {}),
    total: upload.requests.length,
    ...options,
  };
  return withRetries(() => call(ynab.start.$post({ param: { planId }, json })));
}

/**
 * Sends what's left of an upload that has started, until it ends. Throws `UploadPaused` when the day's
 * rows are used up, or the error that stopped it. Returns early, quietly, once `signal` is aborted.
 */
export async function sendUpload(
  planId: string,
  upload: SavedUpload,
  signal: AbortSignal,
  onProgress: (progress: UploadProgress) => void,
): Promise<void> {
  const { uploadId, requests } = upload;
  const total = requests.reduce((n, r) => n + r.writes, 0);
  const transactionsIn = (sent: readonly UploadRequest[]) =>
    sent.reduce((n, r) => n + (r.path === "transactions" ? (r.body["transactions"]?.length ?? 0) : 0), 0);
  const allTransactions = transactionsIn(requests);
  const status = await withRetries(() => call(ynab.$get({ param: { planId } })));
  // It ended before the answer to its last request arrived.
  if (!status.upload && (status.import || requests.length === 0)) return;
  if (status.upload?.uploadId !== uploadId)
    throw new ApiError(409, "import_replaced", "This import has ended, or another one has started since.");

  let position: number | null = status.upload.position;
  while (position !== null && !signal.aborted) {
    const at: number = position;
    const request = requests[at - 1];
    const sent = requests.slice(0, Math.max(0, at - 1));
    onProgress({
      done: sent.reduce((n, r) => n + r.writes, 0),
      total,
      stage: at === 0 ? "clear" : (request?.path ?? "finish"),
      transactions: { done: transactionsIn(sent), total: allTransactions },
    });
    const answer: { position: number | null } = await withRetries(() => {
      if (at === 0) return call(ynab.clear.$post({ param: { planId }, json: { uploadId } }));
      if (request) return sendRequest(planId, uploadId, at, request);
      if (!upload.finish) throw new Error("This import has no last step.");
      return call(
        ynab.finish.$post({
          param: { planId },
          query: { upload: uploadId, position: String(at) },
          json: upload.finish,
        }),
      );
    }).catch((error: unknown) => {
      // `finish` was done, but its answer was lost: the retry finds no unfinished import.
      if (at > requests.length && isReplaced(error)) return { position: null };
      throw error;
    });
    position = answer.position;
  }
}
