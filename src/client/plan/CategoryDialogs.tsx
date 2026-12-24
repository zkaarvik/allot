import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import {
  Button as AriaButton,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Select,
  SelectValue,
  TextField,
} from "react-aria-components";
import { parseAmount } from "../../domain/amountInput";
import { amountText, cents, formatMoney } from "../../domain/money";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";

import { AmountField, CategoryPicker } from "../accounts/fields";
import { ApiError } from "../lib/api";
import { type CategoryChange, useCategoryWrites } from "../lib/manage";
import type { MonthCategory, MonthView } from "../lib/plan";
import { categoriesQuery } from "../lib/register";
import { sharingQuery } from "../lib/sharing";
import { Button } from "../ui/Button";
import { Problem } from "../ui/Problem";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { Popover } from "../ui/Popover";
import { inputClass, labelClass } from "../ui/fieldStyles";

type Group = MonthView["groups"][number];

/** Changes a category's name, group and monthly target. */
export function EditCategoryDialog({
  planId,
  category,
  groups,
  onClose,
}: {
  planId: string;
  category: MonthCategory | null;
  groups: Group[];
  onClose: () => void;
}) {
  return (
    <AppDialog isOpen={category !== null} onClose={onClose} title={category ? `Change ${category.name}` : undefined}>
      {category && <EditCategoryForm planId={planId} category={category} groups={groups} onClose={onClose} />}
    </AppDialog>
  );
}

function EditCategoryForm({
  planId,
  category,
  groups,
  onClose,
}: {
  planId: string;
  category: MonthCategory;
  groups: Group[];
  onClose: () => void;
}) {
  const currency = useCurrency();
  const ownGroups = groups.filter((g) => !g.system);
  const groupId = groups.find((g) => g.categories.some((c) => c.id === category.id))?.id ?? "";
  const [name, setName] = useState(category.name);
  const [group, setGroup] = useState(groupId);
  const [target, setTarget] = useState(
    category.monthlyTarget ? amountText(cents(category.monthlyTarget), currency) : "",
  );
  const [problem, setProblem] = useState<string | null>(null);
  const writes = useCategoryWrites(planId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return setProblem(`Type a name, or cancel to keep "${category.name}".`);
    const amount = target.trim() === "" ? null : parseAmount(target, cents(0), currency);
    if (target.trim() !== "" && amount === null) {
      return setProblem(`"${target.trim()}" isn't an amount. Type a target such as 250, or leave the target empty.`);
    }
    if (amount !== null && amount < 0)
      return setProblem(`A monthly target is ${formatMoney(cents(0), currency)} or more.`);
    const change: CategoryChange = {};
    if (name.trim() !== category.name) change.name = name.trim();
    if (group && group !== groupId) change.groupId = group;
    const monthlyTarget = amount === null || amount === 0 ? null : amount;
    if (monthlyTarget !== category.monthlyTarget) change.monthlyTarget = monthlyTarget;
    if (Object.keys(change).length === 0) return onClose();
    try {
      await writes.changeCategory.run({ categoryId: category.id, ...change });
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <TextField value={name} onChange={setName} autoFocus className="flex flex-col gap-1">
        <Label className={labelClass}>Category name</Label>
        <Input autoComplete="off" maxLength={100} onFocus={(e) => e.currentTarget.select()} className={inputClass} />
      </TextField>
      {ownGroups.length > 1 && (
        <Select
          selectedKey={group || null}
          onSelectionChange={(key) => setGroup(String(key))}
          className="flex flex-col gap-1"
        >
          <Label className={labelClass}>Group</Label>
          <AriaButton
            className={cx(
              inputClass,
              "flex items-center justify-between gap-2 text-left data-focus-visible:border-ink",
            )}
          >
            <SelectValue className="truncate" />
            <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none">
              <path
                d="M4 6l4 4 4-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </AriaButton>
          <Popover
            offset={4}
            className="w-(--trigger-width) rounded-control bg-chalk p-1 text-ink shadow-pop outline-none"
          >
            <ListBox items={ownGroups} className="max-h-[300px] overflow-y-auto outline-none">
              {(g) => (
                <ListBoxItem
                  id={g.id}
                  textValue={g.name}
                  className="flex min-h-10 cursor-default items-center rounded-tab px-2.5 outline-none data-focused:bg-nav data-hovered:bg-nav data-selected:font-semibold"
                >
                  {g.name}
                </ListBoxItem>
              )}
            </ListBox>
          </Popover>
        </Select>
      )}
      <div className="flex flex-col gap-1">
        <AmountField label="Monthly target" value={target} onChange={setTarget} />
        <p className="text-small text-slate">Leave empty for no target.</p>
      </div>
      <Problem message={problem} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={writes.changeCategory.pending}>
          Save
        </Button>
      </div>
    </form>
  );
}

export type RemoveRequest = { category: MonthCategory; mode: "delete" | "merge" };

/**
 * Deletes a category, or merges it into another. Deleting asks where the history goes when the
 * category has spending or money assigned (product plan §5.1); merging always does.
 */
export function RemoveCategoryDialog({
  planId,
  request,
  onClose,
}: {
  planId: string;
  request: RemoveRequest | null;
  onClose: () => void;
}) {
  const title = request
    ? request.mode === "merge"
      ? `Merge ${request.category.name} into another category`
      : `Delete ${request.category.name}`
    : undefined;
  return (
    <AppDialog isOpen={request !== null} onClose={onClose} title={title}>
      {request && <RemoveCategoryForm planId={planId} request={request} onClose={onClose} />}
    </AppDialog>
  );
}

function RemoveCategoryForm({
  planId,
  request,
  onClose,
}: {
  planId: string;
  request: RemoveRequest;
  onClose: () => void;
}) {
  const currency = useCurrency();
  const { category, mode } = request;
  const all = useQuery(categoriesQuery(planId));
  const queryClient = useQueryClient();
  const [needsHome, setNeedsHome] = useState(mode === "merge");
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const writes = useCategoryWrites(planId);

  // Only another spending category can take the history.
  const groups = (all.data?.groups ?? [])
    .map((g) => ({ ...g, categories: g.categories.filter((c) => c.id !== category.id && c.role === "spending") }))
    .filter((g) => g.categories.length > 0);
  const target = groups.flatMap((g) => g.categories).find((c) => c.id === moveTo);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (needsHome && !moveTo) return setProblem("Choose a category.");
    setProblem(null);
    try {
      await writes.deleteCategory.run({
        categoryId: category.id,
        moveTo: moveTo ?? undefined,
        merge: mode === "merge",
      });
      // Its shared category matches went with it.
      void queryClient.invalidateQueries({ queryKey: sharingQuery.queryKey });
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.code === "history_needs_a_home") {
        setNeedsHome(true);
        setProblem(null);
        return;
      }
      setProblem(errorMessage(error));
    }
  }

  const action = mode === "merge" ? (target ? `Merge into ${target.name}` : "Merge") : "Delete";

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      {mode === "delete" && !needsHome && (
        <p>If {category.name} has transactions or money assigned, you'll choose a category to move them to.</p>
      )}
      {needsHome && (
        <>
          <p>
            {mode === "merge"
              ? `Moves ${category.name}'s transactions and assigned money to another category, then deletes ${category.name}.`
              : `${category.name} has transactions or money assigned. Choose a category to move them to.`}
            {category.available !== 0 &&
              ` The ${formatMoney(cents(category.available), currency)} available moves too.`}
          </p>
          <CategoryPicker groups={groups} value={moveTo} onChange={setMoveTo} label="Move to" autoFocus />
        </>
      )}
      <Problem message={problem} />
      <p className="text-small text-slate">You can undo this from Activity.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={writes.deleteCategory.pending || (needsHome && !moveTo)}>
          {action}
        </Button>
      </div>
    </form>
  );
}
