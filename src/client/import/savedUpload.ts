/**
 * An import's requests, kept in this browser (IndexedDB) until it finishes (technical design §10.4). On
 * Cloudflare's free plan a long history takes days, and YNAB's data changes meanwhile, so carrying on
 * needs exactly the requests it started with. They're deleted once the import ends.
 */
import { del, get, keys, set } from "idb-keyval";
import type { FinishBody, UploadRequest } from "../../domain/ynab/batches";

export interface SavedUpload {
  uploadId: string;
  ynabPlanName: string;
  /** So the plan can follow it afterwards. Not needed to clear one. */
  ynabPlanId?: string;
  /** None when this only clears the plan, to end an import. */
  requests: UploadRequest[];
  finish: FinishBody | null;
  /** When this browser kept it, in Unix milliseconds. */
  keptAt?: number;
}

const PREFIX = "allot-ynab-import-";
const key = (planId: string) => `${PREFIX}${planId}`;

/** Answers whether the browser kept it: a private window may refuse. */
export async function keepUpload(planId: string, upload: SavedUpload): Promise<boolean> {
  try {
    await set(key(planId), { ...upload, keptAt: Date.now() });
    // Asks the browser not to clear it when space runs low. Allot works either way.
    void navigator.storage?.persist?.().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

export async function savedUpload(planId: string): Promise<SavedUpload | null> {
  try {
    return (await get<SavedUpload>(key(planId))) ?? null;
  } catch {
    return null;
  }
}

/** The plans whose import this browser holds. */
export async function plansWithSavedUpload(): Promise<string[]> {
  try {
    return (await keys()).flatMap((k) =>
      typeof k === "string" && k.startsWith(PREFIX) ? [k.slice(PREFIX.length)] : [],
    );
  } catch {
    return [];
  }
}

export async function forgetUpload(planId: string): Promise<void> {
  await del(key(planId)).catch(() => undefined);
}
