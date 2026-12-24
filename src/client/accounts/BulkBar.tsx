import { useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { cents } from "../../domain/money";
import { useReadOnly } from "../lib/connection";
import { errorMessage } from "../lib/errorMessage";
import { useFormatMoney } from "../lib/planSettings";
import { type BulkBody, useBulkEdit } from "../lib/reconcile";
import type { CategoryGroup, RegisterTransaction } from "../lib/register";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";
import { ActionItem, ActionMenu } from "../ui/Menu";
import { CategoryPicker } from "./fields";

type Change = BulkBody["change"];

interface BulkBarProps {
  planId: string;
  selected: RegisterTransaction[];
  groups: CategoryGroup[];
  /** Whether the plan shares expenses with another. */
  sharing: boolean;
  onClear: () => void;
}

/** What can be done with the selected rows, at the bottom of the screen while any are selected. */
export function BulkBar({ planId, selected, groups, sharing, onClear }: BulkBarProps) {
  const money = useFormatMoney();
  const readOnly = useReadOnly();
  const bulk = useBulkEdit(planId);
  const [categorising, setCategorising] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const count = selected.length;
  const noun = count === 1 ? "1 transaction" : `${count} transactions`;

  async function run(change: Change) {
    setCategorising(false);
    try {
      await bulk.run({ transactionIds: selected.map((t) => t.id), change });
      onClear();
    } catch (error) {
      showToast({ message: errorMessage(error), tone: "error" });
    }
  }

  return (
    <>
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center p-4">
        {/* `bulk-bar` has no style of its own: the toast sits above it when there is one (Toaster). */}
        <section
          aria-label="Selected transactions"
          className="bulk-bar pointer-events-auto flex animate-[rise_200ms_var(--ease-settle)] flex-wrap items-center gap-2 rounded-panel border-2 border-ink bg-chalk p-2 pl-4 shadow-pop"
        >
          <p aria-live="polite" className="mr-2">
            <span className="font-semibold">{noun}</span>
            <span className="tabular text-slate">, {money(cents(selected.reduce((sum, t) => sum + t.amount, 0)))}</span>
          </p>
          <Button saves variant="primary" size="small" isDisabled={bulk.pending} onPress={() => setCategorising(true)}>
            Change category
          </Button>
          <ActionMenu
            label="Mark the selected transactions"
            trigger={
              <AriaButton
                isDisabled={bulk.pending || readOnly}
                className="inline-flex min-h-9 items-center rounded-control bg-raised px-3.5 text-[0.875rem] font-semibold outline-none data-disabled:opacity-50 data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:bg-raised/70"
              >
                Mark as
              </AriaButton>
            }
          >
            <ActionItem onAction={() => void run({ kind: "cleared", cleared: true })}>Cleared</ActionItem>
            <ActionItem onAction={() => void run({ kind: "cleared", cleared: false })}>Not cleared</ActionItem>
            {sharing && <ActionItem onAction={() => void run({ kind: "share", shared: true })}>Shared</ActionItem>}
            {sharing && <ActionItem onAction={() => void run({ kind: "share", shared: false })}>Not shared</ActionItem>}
          </ActionMenu>
          <Button
            saves
            size="small"
            className="text-negative"
            isDisabled={bulk.pending}
            onPress={() => void run({ kind: "delete" })}
          >
            Delete
          </Button>
          <Button variant="quiet" size="small" onPress={onClear}>
            Deselect
          </Button>
        </section>
      </div>
      <AppDialog isOpen={categorising} onClose={() => setCategorising(false)} title={`Change the category of ${noun}`}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (categoryId) void run({ kind: "categorise", categoryId });
          }}
        >
          <CategoryPicker label="Category" groups={groups} value={categoryId} onChange={setCategoryId} autoFocus />
          <p className="text-small text-slate">
            Split transactions and transfers between budget accounts won't change.
          </p>
          <div className="flex justify-end gap-2">
            <Button onPress={() => setCategorising(false)}>Cancel</Button>
            <Button saves variant="primary" type="submit" isDisabled={!categoryId}>
              Save
            </Button>
          </div>
        </form>
      </AppDialog>
    </>
  );
}
