/** The stages of the import's long waits, in the words people see. */
import type { Stage } from "./WorkProgress";
import type { UploadProgress } from "./upload";
import type { UpdateProgress } from "./runUpdate";
import { count, megabytes, number } from "./words";
import { GIVE_UP_AFTER_MS, type ReadProgress } from "./ynabApi";

const waiting = (seconds: number) =>
  seconds < 60
    ? "A long history can take a minute or two."
    : seconds < 180
      ? "Still waiting. YNAB takes longer to put together a long history."
      : `Slower than usual. Allot stops if it hears nothing for ${GIVE_UP_AFTER_MS / 60_000} minutes.`;

/** Reading a plan: from YNAB, or from a file, which is only checked. */
export function readStages(progress: ReadProgress, fromFile: boolean): Stage[] {
  const check = { id: "checking", label: "Check that Allot can read it" };
  if (fromFile) return [check];
  return [
    { id: "waiting", label: "Wait for YNAB to prepare your history", detail: waiting },
    {
      id: "downloading",
      label: "Download it",
      ...(progress.stage === "downloading" ? { detail: `${megabytes(progress.bytes)} so far` } : {}),
    },
    check,
  ];
}

/** An update: `reads` is where YNAB's plan comes from, or null when it was read already. */
export function updateStages(progress: ReadProgress | UpdateProgress, reads: "ynab" | "file" | null): Stage[] {
  const read =
    reads === null
      ? []
      : readStages(progress.stage === "downloading" ? progress : { stage: "waiting" }, reads === "file");
  return [
    ...read,
    { id: "comparing", label: "Compare it with Allot" },
    {
      id: "saving",
      label: "Save what changed",
      ...(progress.stage === "saving" && progress.total > 1
        ? { detail: `Part ${number(progress.done + 1)} of ${number(progress.total)}` }
        : {}),
    },
  ];
}

const UPLOAD_STAGE: Record<UploadProgress["stage"], string> = {
  clear: "clear",
  accounts: "lists",
  categories: "lists",
  payees: "lists",
  transactions: "transactions",
  scheduled: "months",
  assignments: "months",
  totals: "months",
  finish: "finish",
};
export const uploadStageOf = (progress: UploadProgress | null) => (progress ? UPLOAD_STAGE[progress.stage] : "clear");

export function uploadStages(progress: UploadProgress | null): Stage[] {
  const t = progress?.transactions;
  return [
    { id: "clear", label: "Get the plan ready" },
    { id: "lists", label: "Save accounts, categories and payees" },
    {
      id: "transactions",
      label: "Save transactions",
      ...(t ? { detail: `${number(t.done)} of ${count(t.total, "transaction")}` } : {}),
    },
    { id: "months", label: "Save scheduled transactions and monthly amounts" },
    { id: "finish", label: "Check that everything arrived" },
  ];
}
