import { type FormEvent, useState } from "react";
import { cents } from "../../domain/money";
import { monthName, type Month } from "../../domain/months";
import { useAssignMany, useCategoryWrites, useMoves } from "../lib/manage";
import type { MonthView } from "../lib/plan";
import { useFormatMoney } from "../lib/planSettings";
import { useThisMonth } from "../lib/thisMonth";
import { Button } from "../ui/Button";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { AppDialog } from "../ui/Dialog";
import type { RestoreFocus } from "../ui/Surface";
import { type HideRequest, hidingMoney, sumAvailable } from "./hiding";
import { visibleGroups } from "./visibleGroups";

interface HideDialogProps {
  planId: string;
  month: Month;
  request: HideRequest | null;
  /** The month's groups, hidden ones too. */
  groups: MonthView["groups"];
  /** Whether money can be moved in the month. It can't be in one too far ahead. */
  canMove: boolean;
  /** Called once it's hidden, before the dialog closes. */
  onHidden: (request: HideRequest) => void;
  /** Where the focus goes once it closes, since what opened it may be gone. */
  restoreFocus: RestoreFocus;
  onClose: () => void;
}

const WAITING = "waiting";

/** Hides a category or group that has money: says how much, and offers to move it first (product plan §5.1). */
export function HideDialog({ request, restoreFocus, ...props }: HideDialogProps) {
  const group = props.groups.find((g) => g.id === request?.groupId);
  const name = request?.categoryId ? group?.categories.find((c) => c.id === request.categoryId)?.name : group?.name;
  return (
    <AppDialog
      isOpen={request !== null}
      onClose={props.onClose}
      title={name && `Hide ${name}`}
      restoreFocus={restoreFocus}
    >
      {request && group && name && <HideForm {...props} request={request} group={group} name={name} />}
    </AppDialog>
  );
}

function HideForm({
  planId,
  month,
  request,
  group,
  name,
  groups,
  canMove,
  onHidden,
  onClose,
}: Omit<HideDialogProps, "restoreFocus"> & { request: HideRequest; group: MonthView["groups"][number]; name: string }) {
  const formatMoney = useFormatMoney();
  const today = useThisMonth();
  const { groupId, categoryId } = request;
  const [moveTo, setMoveTo] = useState(WAITING);
  /** The amount being moved, so the text keeps it while the plan's own goes down to nothing. */
  const [moving, setMoving] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const writes = useCategoryWrites(planId);
  const moves = useMoves(planId, month);
  const assignMany = useAssignMany(planId, month);

  const sources = hidingMoney(group, categoryId);
  const total = formatMoney(cents(moving ?? sumAvailable(sources)));
  // Nothing to move is left when moving worked but hiding didn't, and it's tried again.
  const hasMoney = moving !== null || sources.length > 0;

  const choices = [
    { id: WAITING, name: "Waiting for a job" },
    ...visibleGroups(groups)
      .filter((g) => categoryId !== null || g.id !== groupId)
      .flatMap((g) =>
        g.categories.filter((c) => c.id !== categoryId).map((c) => ({ id: c.id, name: c.name, note: g.name })),
      ),
  ];

  async function moveMoney() {
    if (moveTo === WAITING) {
      const amounts = sources.map((c) => ({ categoryId: c.id, amount: cents(c.assigned - c.available) }));
      await assignMany.run({ amounts });
      return;
    }
    for (const c of sources)
      await moves.run({ fromCategoryId: c.id, toCategoryId: moveTo, amount: cents(c.available) });
  }

  async function hide(move: boolean) {
    setSaving(true);
    try {
      if (move && sources.length > 0) {
        setMoving(sumAvailable(sources));
        await moveMoney();
      }
      if (categoryId === null) await writes.updateGroup.run({ groupId, hidden: true });
      else await writes.updateCategory.run({ categoryId, hidden: true });
      onHidden(request);
      onClose();
    } catch {
      // The toast says what went wrong. What's left to do can be tried again here.
      setSaving(false);
      setMoving(null);
    }
  }

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void hide(canMove);
      }}
      className="flex flex-col gap-4"
    >
      {hasMoney && (
        <p>
          {name} has {total} available{month !== today && ` in ${monthName(month, today)}`}. The plan's totals still
          count money in hidden categories.
        </p>
      )}
      {hasMoney && canMove && (
        <ChoiceSelect label="Move the money to" value={moveTo} onChange={setMoveTo} options={choices} />
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        {hasMoney && canMove ? (
          <>
            <Button isDisabled={saving} onPress={() => void hide(false)}>
              Hide
            </Button>
            <Button type="submit" variant="primary" isDisabled={saving}>
              Move {total} and hide
            </Button>
          </>
        ) : (
          <Button type="submit" variant="primary" isDisabled={saving}>
            Hide
          </Button>
        )}
      </div>
    </form>
  );
}
