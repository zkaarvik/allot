/**
 * Deletes the data of imports that can't carry on, whenever Allot opens (technical design §10.4): ones that
 * were stopped, or finished or started over in another browser. Each is a plan's whole history.
 */
import { ApiError, call } from "../lib/api";
import { planApi } from "../lib/plan";
import { forgetUpload, plansWithSavedUpload, savedUpload } from "./savedUpload";

/** An import is kept a moment before the server hears of it, so another tab leaves a new one alone. */
const NEW_FOR_MS = 60 * 60 * 1000;

export async function forgetLeftoverImports(now = Date.now()): Promise<void> {
  for (const planId of await plansWithSavedUpload()) {
    const saved = await savedUpload(planId);
    if (!saved || now - (saved.keptAt ?? 0) < NEW_FOR_MS) continue;
    if (!(await isLeftover(planId, saved.uploadId))) continue;
    // Another may have started here while the server answered.
    if ((await savedUpload(planId))?.uploadId === saved.uploadId) await forgetUpload(planId);
  }
}

/** Only when the server says so: offline or signed out, it may still be needed. */
async function isLeftover(planId: string, uploadId: string): Promise<boolean> {
  try {
    const { upload } = await call(planApi.import.ynab.$get({ param: { planId } }));
    return upload?.uploadId !== uploadId;
  } catch (error) {
    return error instanceof ApiError && error.code === "plan_not_found";
  }
}
