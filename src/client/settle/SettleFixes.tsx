import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, call } from "../lib/api";
import { useReadOnly } from "../lib/connection";
import { errorMessage } from "../lib/errorMessage";
import { accountsQuery, planKeys } from "../lib/plan";
import { categoriesQuery } from "../lib/register";
import type { SettlementPreview, SettleView } from "../lib/settle";
import { sharingQuery } from "../lib/sharing";
import { type Choice, ChoiceSelect } from "../ui/ChoiceSelect";
import { cx } from "../ui/cx";
import type { Plan } from "./shares";

const NONE = "none";

type Problem = SettlementPreview["problems"][number];
/** A choice still missing in one plan: where a shared category's money goes, or the settlement account. */
type Fix = { planId: string; fix: NonNullable<Problem["fix"]> };

const keyOf = ({ planId, fix }: Fix) => `${planId}:${fix.kind === "category" ? fix.sharedCategoryId : "account"}`;

/**
 * What to choose before a tab can be settled, in either plan (product plan §6.4). Each choice saves as it's
 * made, as it would in Settings, and the preview follows. Its field stays while the dialog is open, so a
 * wrong choice can be changed.
 */
export function SettleFixes({
  problems,
  v,
  me,
  onSaving,
}: {
  problems: readonly Problem[];
  v: SettleView;
  me: Plan;
  onSaving: (saving: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [made, setMade] = useState<(Fix & { value: string })[]>([]);
  const [error, setError] = useState<string | null>(null);

  const missing = problems.flatMap(({ planId, fix }) => (planId && fix ? [{ planId, fix }] : []));
  const other = problems.filter((p) => !p.fix);
  const chosen = new Map(made.map((m) => [keyOf(m), m.value]));
  // This plan's first, each in an order that doesn't change as they're chosen.
  const fixes = [...new Map([...missing, ...made].map((f) => [keyOf(f), f])).values()].sort(
    (a, b) => Number(b.planId === me.id) - Number(a.planId === me.id) || (keyOf(a) < keyOf(b) ? -1 : 1),
  );
  if (fixes.length === 0 && other.length === 0) return null;

  async function choose(fix: Fix, value: string) {
    const before = made;
    setError(null);
    setMade([...made.filter((m) => keyOf(m) !== keyOf(fix)), { ...fix, value }]);
    onSaving(true);
    const param = { planId: fix.planId };
    try {
      if (fix.fix.kind === "category") {
        await call(
          api.sharing.plans[":planId"].mappings.$put({
            param,
            json: { settlement: [{ sharedCategoryId: fix.fix.sharedCategoryId, categoryId: value }] },
          }),
        );
      } else {
        await call(api.sharing.plans[":planId"]["settlement-account"].$put({ param, json: { accountId: value } }));
      }
      // The preview is read with this plan's data, and what's owed to each category follows in the plan that changed.
      await Promise.all(
        [sharingQuery.queryKey, planKeys.all(me.id), planKeys.all(fix.planId)].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    } catch (e) {
      setMade(before);
      setError(errorMessage(e));
    } finally {
      onSaving(false);
    }
  }

  const waiting = problems.length > 0;
  return (
    <section
      aria-label="Before settling"
      className={cx(
        "flex flex-col gap-3 rounded-control border-[1.5px] p-3",
        waiting ? "border-transparent bg-needs text-needs-text" : "border-rule",
      )}
    >
      {other.map((p) => (
        <p key={p.text}>{p.text}</p>
      ))}
      {fixes.length > 0 && (
        <>
          <p className="font-semibold">
            {waiting ? "Before settling, choose where the money goes:" : "Where the money goes:"}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {fixes.map((fix) => (
              <FixField
                key={keyOf(fix)}
                fix={fix}
                v={v}
                me={me}
                waiting={waiting}
                value={chosen.get(keyOf(fix)) ?? null}
                onChange={(value) => void choose(fix, value)}
              />
            ))}
          </div>
          <p className="text-small">Saved in Settings for next time.</p>
        </>
      )}
      {error && (
        <p role="alert" className="text-negative">
          {error}
        </p>
      )}
    </section>
  );
}

function FixField({
  fix: { planId, fix },
  v,
  me,
  waiting,
  value,
  onChange,
}: {
  fix: Fix;
  v: SettleView;
  me: Plan;
  waiting: boolean;
  value: string | null;
  onChange: (id: string) => void;
}) {
  const readOnly = useReadOnly();
  const isCategory = fix.kind === "category";
  const categories = useQuery({ ...categoriesQuery(planId), enabled: isCategory });
  const accounts = useQuery({ ...accountsQuery(planId), enabled: !isCategory });
  const plan = v.planA.id === planId ? v.planA : v.planB;
  const inPlan = planId === me.id ? "in your plan" : `in ${plan.personName}'s plan`;
  const label =
    fix.kind === "category"
      ? `Category for ${v.sharedCategories.find((c) => c.id === fix.sharedCategoryId)?.name ?? "a shared category"} ${inPlan}`
      : `Settlement account ${inPlan}`;
  const source = isCategory ? categories : accounts;
  const options: Choice[] = isCategory
    ? (categories.data?.groups ?? [])
        .filter((g) => !g.system)
        .flatMap((g) =>
          g.categories.filter((c) => c.role === "spending").map((c) => ({ id: c.id, name: `${c.name} (${g.name})` })),
        )
    : (accounts.data?.accounts ?? []).filter((a) => a.onBudget && !a.closed).map((a) => ({ id: a.id, name: a.name }));
  const none = source.data && options.length === 0;
  return (
    <ChoiceSelect
      label={label}
      labelClassName={waiting ? "text-needs-text!" : ""}
      value={value ?? NONE}
      onChange={(id) => id !== NONE && id !== value && onChange(id)}
      options={[...(value ? [] : [{ id: NONE, name: "Not chosen yet" }]), ...options]}
      isDisabled={readOnly || !source.data || options.length === 0}
      description={
        source.error?.message ??
        (none
          ? `There are no ${isCategory ? "categories" : "budget accounts"} ${inPlan} yet. Add one first.`
          : undefined)
      }
    />
  );
}
