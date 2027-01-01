import { useState } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { notAnAmount, parseAmount } from "../../domain/amountInput";
import { dayLabel } from "../../domain/dates";
import { amountText, cents, formatMoney } from "../../domain/money";
import { FULL_BPS, parseShareBps, usualShareOf } from "../../domain/settlement";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";
import type { SettleItem, SettleView, SettleWrites } from "../lib/settle";
import { useToday } from "../lib/thisMonth";
import { useProblem } from "../lib/useProblem";
import { Button } from "../ui/Button";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { Money } from "../ui/Money";
import { inputClass, labelClass } from "../ui/fieldStyles";
import { Problem } from "../ui/Problem";
import { otherOf, partOf, type Plan, planOf, shareBps } from "./shares";

type SplitChoice = "half" | "usual" | "other_all" | "custom";

function splitChoices(v: SettleView, payerPlanId: string) {
  const usual = usualShareOf(
    { usualSplitPlanId: v.pair.usualSplitPlanId, usualSplitBps: v.pair.usualSplitBps },
    payerPlanId,
  );
  const payer = planOf(v, payerPlanId);
  return {
    usual,
    options: [
      { id: "half", name: "50/50" },
      ...(usual !== FULL_BPS / 2
        ? [{ id: "usual", name: `The usual split: ${payer.personName} ${usual / 100}%` }]
        : []),
      { id: "other_all", name: `${otherOf(v, payerPlanId).personName} owes all of it` },
      { id: "custom", name: `Custom share for ${payer.personName}` },
    ],
  };
}

function choiceOf(bps: number, usual: number): SplitChoice {
  return bps === FULL_BPS / 2 ? "half" : bps === usual ? "usual" : bps === 0 ? "other_all" : "custom";
}

function SplitFields({
  v,
  payerPlanId,
  choice,
  setChoice,
  percent,
  setPercent,
}: {
  v: SettleView;
  payerPlanId: string;
  choice: SplitChoice;
  setChoice: (c: SplitChoice) => void;
  percent: string;
  setPercent: (p: string) => void;
}) {
  const { options } = splitChoices(v, payerPlanId);
  return (
    <>
      <ChoiceSelect label="Split" value={choice} onChange={(id) => setChoice(id as SplitChoice)} options={options} />
      {choice === "custom" && (
        <TextField value={percent} onChange={setPercent} className="flex max-w-[260px] flex-col gap-1">
          <Label className={labelClass}>{planOf(v, payerPlanId).personName}'s share (%)</Label>
          <Input inputMode="decimal" autoComplete="off" className={inputClass} />
        </TextField>
      )}
    </>
  );
}

/** The payer's share in basis points from the split fields, or a problem to show. */
function shareFrom(choice: SplitChoice, percent: string, usual: number): number | string {
  if (choice === "half") return FULL_BPS / 2;
  if (choice === "usual") return usual;
  if (choice === "other_all") return 0;
  return parseShareBps(percent) ?? "The share is a percentage from 0 to 100, with at most two decimals.";
}

interface ItemFormProps {
  item: SettleItem;
  v: SettleView;
  me: Plan;
  /** The open tab an item to share would go on; null when none is open. */
  tab: SettleView["tabs"][number] | null;
  writes: SettleWrites;
  onClose: () => void;
}

/**
 * A shared item: where it came from, its category, split and shared part, and moving it between tabs. One
 * that's waiting to be shared can be saved and added to the tab with one button.
 */
export function ItemForm({ item, v, me, tab, writes, onClose }: ItemFormProps) {
  const currency = useCurrency();
  const today = useToday();
  const { usual } = splitChoices(v, item.payerPlanId);
  const [categoryId, setCategoryId] = useState(item.sharedCategoryId ?? "");
  const [choice, setChoice] = useState<SplitChoice>(choiceOf(item.payerShareBps, usual));
  const [percent, setPercent] = useState(String(item.payerShareBps / 100));
  const [amount, setAmount] = useState(
    formatMoney(cents(Math.abs(item.sharedAmount)), currency).replace(/^[^\d]+/, ""),
  );
  const [saving, setSaving] = useState(false);
  const categories = v.sharedCategories.filter((c) => !c.archived || c.id === item.sharedCategoryId);

  const payer = planOf(v, item.payerPlanId);
  const adding = item.tabId === null ? tab : null;
  const otherTabs = item.tabId === null ? [] : v.tabs.filter((t) => t.id !== item.tabId);
  /** The shared part as typed, with the item's own sign, or null when it isn't an amount above zero. */
  const typed = parseAmount(amount, cents(0), currency);
  const sharedAmount = typed === null || typed === 0 ? null : Math.sign(item.originalAmount) * Math.abs(typed);
  const payerShare = shareFrom(choice, percent, usual);
  const { problem, setProblem, needsFix } = useProblem(() => [
    categoryId ? null : "Choose a shared category.",
    typeof payerShare === "string" ? payerShare : null,
    sharedPartProblem(),
  ]);

  function sharedPartProblem(): string | null {
    const whole = cents(Math.abs(item.originalAmount));
    if (typed === null && amount.trim() !== "")
      return `${notAnAmount(amount, cents(0), currency)} Type one such as ${amountText(whole, currency)}.`;
    if (sharedAmount === null) return "Type a shared part above zero.";
    if (Math.abs(sharedAmount) > whole)
      return `The shared part can't be more than the whole, ${formatMoney(whole, currency)}.`;
    return null;
  }

  async function save(addTo: string | null) {
    if (needsFix() || typeof payerShare === "string" || sharedAmount === null) return;
    setSaving(true);
    try {
      await writes.updateItem.run({
        itemId: item.id,
        sharedCategoryId: categoryId,
        payerShareBps: payerShare,
        sharedAmount,
      });
      if (addTo) await writes.move.run({ itemIds: [item.id], tabId: addTo });
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  /** Takes the item off its tab, or moves it to another. */
  async function move(tabId: string | null) {
    setSaving(true);
    try {
      await writes.move.run({ itemIds: [item.id], tabId });
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const mine = payer.id === me.id;
  const whole = formatMoney(cents(Math.abs(item.originalAmount)), currency);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save(adding?.id ?? null);
      }}
      className="flex flex-col gap-4"
    >
      <p className="text-slate">
        {mine ? "You" : payer.personName} {item.originalAmount < 0 ? "got" : "paid"} {whole}
        {item.accountName && ` ${item.originalAmount < 0 ? "in" : "from"} ${item.accountName}`} on{" "}
        {dayLabel(item.date, today)}.
        {item.categoryName && ` It's in ${item.categoryName} in ${mine ? "your" : `${payer.personName}'s`} plan.`}
      </p>
      <ChoiceSelect
        label="Shared category"
        value={categoryId}
        onChange={setCategoryId}
        options={[
          ...(categoryId ? [] : [{ id: "", name: "Choose one" }]),
          ...categories.map((c) => ({ id: c.id, name: c.name })),
        ]}
      />
      <SplitFields
        v={v}
        payerPlanId={item.payerPlanId}
        choice={choice}
        setChoice={setChoice}
        percent={percent}
        setPercent={setPercent}
      />
      <TextField value={amount} onChange={setAmount} className="flex max-w-[260px] flex-col gap-1">
        <Label className={labelClass}>Shared part</Label>
        <Input inputMode="decimal" autoComplete="off" className={inputClass} />
        <p className="text-small text-slate">Out of {whole}.</p>
      </TextField>
      {typeof payerShare === "number" && sharedAmount !== null && (
        <p className="font-semibold">
          Your share:{" "}
          <Money amount={partOf(sharedAmount, shareBps({ payerPlanId: payer.id, payerShareBps: payerShare }, me.id))} />
        </p>
      )}
      <Problem message={problem} />
      <div className="flex flex-wrap justify-end gap-2">
        {item.tabId !== null && (
          <div className="mr-auto -ml-3.5 flex sm:-ml-2.5 flex-wrap">
            <Button saves variant="quiet" isDisabled={saving} onPress={() => void move(null)}>
              Take off the tab
            </Button>
            {otherTabs.map((t) => (
              <Button key={t.id} saves variant="quiet" isDisabled={saving} onPress={() => void move(t.id)}>
                Move to {t.name}
              </Button>
            ))}
          </div>
        )}
        <Button onPress={onClose}>Cancel</Button>
        {adding && (
          <Button saves isDisabled={saving} onPress={() => void save(null)}>
            Save
          </Button>
        )}
        <Button saves type="submit" variant="primary" isDisabled={saving}>
          {adding ? `Save and add to ${adding.name}` : "Save"}
        </Button>
      </div>
    </form>
  );
}
