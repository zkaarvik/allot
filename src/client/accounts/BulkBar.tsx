import { useState } from "react";
import { cents } from "../../domain/money";
import { errorMessage } from "../lib/errorMessage";
import { useFormatMoney } from "../lib/planSettings";
import { type BulkBody, useBulkEdit } from "../lib/reconcile";
import type { CategoryGroup, RegisterTransaction } from "../lib/register";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";
import { byKeyboard } from "../ui/focus";
import { ActionItem, ActionMenu, ActionSection, ActionSeparator, type MenuPoint, PointMenu } from "../ui/Menu";
import { CategoryPicker } from "./fields";
import { markNotCleared } from "./selection";

type Change = BulkBody["change"];

interface BulkBarProps {
  planId: string;
  selected: RegisterTransaction[];
  groups: CategoryGroup[];
  /** Whether the plan shares expenses with another. */
  sharing: boolean;
  /** Where a selected row was right-clicked, for a menu of the same changes. */
  menu: { at: MenuPoint; onClose: () => void } | null;
  onClear: () => void;
  /** Puts the focus on a ticked row, when the bar goes with the button that had it. */
  onLeave: () => void;
}

/** What can be done with the selected rows, at the bottom of the screen while any are selected. */
export function BulkBar({ planId, selected, groups, sharing, menu, onClear, onLeave }: BulkBarProps) {
  const money = useFormatMoney();
  const bulk = useBulkEdit(planId);
  const [categorising, setCategorising] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  /** Whether a change is being saved that takes the selection with it. The marks leave it for another. */
  const [leaving, setLeaving] = useState(false);
  const count = selected.length;
  const noun = count === 1 ? "1 transaction" : `${count} transactions`;

  async function run(change: Change) {
    const keeps = change.kind === "cleared" || change.kind === "share";
    setCategorising(false);
    if (!keeps) setLeaving(true);
    try {
      await bulk.run({ transactionIds: selected.map((t) => t.id), change });
      if (!keeps) onClear();
    } catch (error) {
      showToast({ message: errorMessage(error), tone: "error" });
    } finally {
      if (!keeps) setLeaving(false);
    }
  }

  const marks = (
    <>
      <ActionItem onAction={() => void run({ kind: "cleared", cleared: true })}>Cleared</ActionItem>
      <ActionItem onAction={() => void run(markNotCleared(selected))}>Not cleared</ActionItem>
      {sharing && <ActionItem onAction={() => void run({ kind: "share", shared: true })}>Shared</ActionItem>}
      {sharing && <ActionItem onAction={() => void run({ kind: "share", shared: false })}>Not shared</ActionItem>}
    </>
  );

  return (
    <>
      {menu && !leaving && (
        <PointMenu at={menu.at} label={noun} onClose={menu.onClose}>
          <ActionSection title={noun}>
            <ActionItem onAction={() => setCategorising(true)}>Change category</ActionItem>
          </ActionSection>
          <ActionSection title="Mark as">{marks}</ActionSection>
          <ActionSeparator />
          <ActionItem tone="danger" onAction={() => void run({ kind: "delete" })}>
            Delete
          </ActionItem>
        </PointMenu>
      )}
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
          <Button saves variant="primary" size="small" isDisabled={leaving} onPress={() => setCategorising(true)}>
            Change category
          </Button>
          <ActionMenu
            label="Mark the selected transactions"
            trigger={
              <Button saves size="small" isDisabled={leaving}>
                Mark as
              </Button>
            }
          >
            {marks}
          </ActionMenu>
          <Button
            saves
            size="small"
            className="text-negative"
            isDisabled={leaving}
            onPress={() => void run({ kind: "delete" })}
          >
            Delete
          </Button>
          <Button
            variant="quiet"
            size="small"
            onPress={(event) => {
              // A click leaves the page where it's scrolled to.
              if (byKeyboard(event)) onLeave();
              onClear();
            }}
          >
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
