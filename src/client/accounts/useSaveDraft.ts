import { useTransactionWrites } from "../lib/register";
import { useScheduledWrites } from "../lib/scheduled";
import { rememberAccount } from "../lib/lastAccount";
import { type Built, isScheduled, scheduleBody, type TransactionDraft } from "./transactionForm";

/** What was added: its activity ID, and its transactions' IDs, or null for one that's scheduled. */
export interface Added {
  activityId: string;
  transactionIds: string[] | null;
}

/** Saves a draft that `buildDraft` has checked: as a transaction, a transfer, or a scheduled one when it's still to come. `shared` marks a new transaction as shared. Resolves once the registers are read again, with what was added, or null after a change. */
export function useSaveDraft(planId: string, today: string) {
  const writes = useTransactionWrites(planId);
  const scheduled = useScheduledWrites(planId);
  return {
    pending: writes.pending || scheduled.create.pending || scheduled.update.pending || scheduled.remove.pending,
    async save(draft: TransactionDraft, built: Extract<Built, { ok: true }>, shared = false): Promise<Added | null> {
      const { id, opened } = draft;
      let added: Added | null = null;
      if (isScheduled(draft, today)) {
        const body = scheduleBody(built, draft.repeat);
        if (draft.scheduledId) await scheduled.update.run({ id: draft.scheduledId, body });
        else added = { activityId: (await scheduled.create.run(body)).activityId, transactionIds: null };
      } else if (built.kind === "transfer") {
        const { amount, date, memo, categoryId, lines } = built.body;
        if (id) await writes.updateTransfer(id, { amount, date, memo, categoryId, lines, opened: opened?.transfer });
        else {
          const { activityId, value } = await writes.createTransfer(built.body);
          added = { activityId, transactionIds: [value.from.id, value.to.id] };
        }
      } else {
        if (id) await writes.update(id, { ...built.body, opened: opened?.transaction });
        else {
          const { activityId, value } = await writes.create(shared ? { ...built.body, shared } : built.body);
          added = { activityId, transactionIds: [value.id] };
        }
      }
      if (!id && !draft.scheduledId && built.kind === "transaction") rememberAccount(planId, built.body.accountId);
      return added;
    },
    remove: (draft: TransactionDraft): Promise<unknown> =>
      draft.scheduledId
        ? scheduled.remove.run(draft.scheduledId)
        : draft.id
          ? writes.remove(draft.id)
          : Promise.resolve(),
  };
}
