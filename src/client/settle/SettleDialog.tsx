import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { formatMoney } from "../../domain/money";
import { errorMessage } from "../lib/errorMessage";
import { useCurrency } from "../lib/planSettings";
import { previewQuery, type SettleView, type SettleWrites } from "../lib/settle";
import { Button } from "../ui/Button";
import { CategoryTable } from "./CategoryTable";
import { PlanLegs } from "./PlanLegs";
import { SettleFixes } from "./SettleFixes";
import { otherOf, owesText, type Plan, sideOf, totalsFor } from "./shares";

/** What settling a tab will do in each plan, anything to choose first, and the button that does it. */
export function SettleDialog({
  planId,
  tabId,
  v,
  me,
  writes,
  onSettled,
  onClose,
}: {
  planId: string;
  tabId: string;
  v: SettleView;
  me: Plan;
  writes: SettleWrites;
  onSettled: (settlementId: string) => void;
  onClose: () => void;
}) {
  const currency = useCurrency();
  const preview = useQuery(previewQuery(planId, tabId));
  const [problem, setProblem] = useState<string | null>(null);
  /** A choice made here is being saved, so the preview is about to change. */
  const [choosing, setChoosing] = useState(false);
  if (preview.isPending) return <p className="text-slate">Working out the settlement…</p>;
  if (preview.isError)
    return (
      <p role="alert" className="text-negative">
        {preview.error.message}
      </p>
    );
  const p = preview.data;
  const sharedName = new Map(v.sharedCategories.map((c) => [c.id, c.name]));
  const other = otherOf(v, me.id);
  const totals = totalsFor(p.result, sideOf(v, me.id));
  const left = v.toShare.length;

  async function confirm() {
    setProblem(null);
    try {
      const done = await writes.settle.run({ tabId, netA: p.result.netA });
      onSettled(done.value.settlementId);
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-small font-semibold text-slate">{p.tabName}</p>
        <p className="font-display text-amount font-extrabold">
          {owesText(other.personName, totals.owedToMe, currency)}
        </p>
        {p.result.transfer && (
          <p className="mt-1 text-slate">
            {p.result.transfer.from === sideOf(v, me.id) ? `Send ${other.personName}` : `${other.personName} sends you`}{" "}
            an e-Transfer for {formatMoney(p.result.transfer.amount, currency)}.
          </p>
        )}
        {left > 0 && (
          <p className="mt-1 text-slate">
            {left === 1 ? "The one not on a tab isn't included." : `The ${left} not on a tab aren't included.`}
          </p>
        )}
      </div>
      <CategoryTable totals={totals} otherName={other.personName} sharedName={sharedName} />
      <PlanLegs
        legs={p.legs}
        planId={me.id}
        empty={(leg) =>
          p.problems.some((item) => item.planId === leg.planId)
            ? "Shown once you've made the choices below."
            : "Nothing to move."
        }
      />
      <SettleFixes problems={p.problems} v={v} me={me} onSaving={setChoosing} />
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button
          saves
          variant="primary"
          isDisabled={p.problems.length > 0 || choosing || writes.settle.pending}
          onPress={() => void confirm()}
        >
          {p.result.transfer ? `Settle ${formatMoney(p.result.transfer.amount, currency)}` : "Settle"}
        </Button>
      </div>
    </div>
  );
}
