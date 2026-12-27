import { useTransactionWrites } from "../lib/register";
import { useScheduledWrites } from "../lib/scheduled";
import { rememberAccount } from "../lib/lastAccount";
import { type Built, isScheduled, scheduleBody, type TransactionDraft } from "./transactionForm";

/** Saves a draft that `buildDraft` has checked: as a transaction, a transfer, or a scheduled one when it's still to come. `shared` marks a new transaction as shared. */
export function useSaveDraft(planId: string, today: string) {
  const writes = useTransactionWrites(planId);
  const scheduled = useScheduledWrites(planId);
  return {
    pending: writes.pending || scheduled.create.pending || scheduled.update.pending || scheduled.remove.pending,
    async save(draft: TransactionDraft, built: Extract<Built, { ok: true }>, shared = false): Promise<void> {
      const { id, opened } = draft;
      if (isScheduled(draft, today)) {
        const body = scheduleBody(built, draft.repeat);
        await (draft.scheduledId ? scheduled.update.run({ id: draft.scheduledId, body }) : scheduled.create.run(body));
      } else if (built.kind === "transfer") {
        const { amount, date, memo, categoryId, lines } = built.body;
        await (id
          ? writes.updateTransfer(id, { amount, date, memo, categoryId, lines, opened: opened?.transfer })
          : writes.createTransfer(built.body));
      } else {
        await (id
          ? writes.update(id, { ...built.body, opened: opened?.transaction })
          : writes.create(shared ? { ...built.body, shared } : built.body));
      }
      if (!id && !draft.scheduledId && built.kind === "transaction") rememberAccount(planId, built.body.accountId);
    },
    remove: (draft: TransactionDraft): Promise<unknown> =>
      draft.scheduledId
        ? scheduled.remove.run(draft.scheduledId)
        : draft.id
          ? writes.remove(draft.id)
          : Promise.resolve(),
  };
}
