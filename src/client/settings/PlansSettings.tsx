/** The household's plans, and making a new one in a chosen currency. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { currencyName } from "../../domain/currency";
import { api, call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { meQuery } from "../lib/queries";
import { showToast } from "../lib/toast";
import { useProblem } from "../lib/useProblem";
import { Button } from "../ui/Button";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { Field } from "../ui/Field";
import { Problem } from "../ui/Problem";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { rowRule } from "../ui/Panel";
import { currencyChoices } from "./choices";
import { Part, Rows } from "./forms";

export function PlansSettings({ planId }: { planId: string }) {
  const plans = useQuery(meQuery).data?.plans ?? [];
  const [making, setMaking] = useState(false);
  return (
    <Part
      id="plans"
      title="Plans"
      about="Each plan has its own accounts, categories and currency."
      action={
        <Button saves variant="primary" size="small" onPress={() => setMaking(true)}>
          Make a new plan
        </Button>
      }
    >
      <Rows>
        {plans.map((plan) => (
          <li key={plan.id} className={cx("flex min-h-12 items-center justify-between gap-4 py-1.5", rowRule())}>
            <span className="min-w-0">
              <span className="block truncate font-semibold">{plan.name}</span>
              <span className="block truncate text-small text-slate">
                {plan.personName}'s money, in {currencyName(plan.currency)}
              </span>
            </span>
            {plan.id === planId ? (
              <span className="flex-none text-small text-slate">Open now</span>
            ) : (
              <Link
                to="/plans/$planId"
                params={{ planId: plan.id }}
                aria-label={`Open ${plan.name}`}
                className="flex-none rounded-tab py-2 font-semibold underline underline-offset-2"
              >
                Open
              </Link>
            )}
          </li>
        ))}
      </Rows>
      <AppDialog isOpen={making} onClose={() => setMaking(false)} title="Make a new plan">
        {making && (
          <NewPlanForm
            startingCurrency={plans.find((p) => p.id === planId)?.currency ?? "CAD"}
            onClose={() => setMaking(false)}
          />
        )}
      </AppDialog>
    </Part>
  );
}

function NewPlanForm({ startingCurrency, onClose }: { startingCurrency: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [personName, setPersonName] = useState("");
  const [currency, setCurrency] = useState(startingCurrency);
  const { problem, setProblem, needsFix } = useProblem(() => [
    name.trim() ? null : "Give the new plan a name, such as Mom and Dad's plan.",
    personName.trim() ? null : "Say whose money the new plan tracks, such as Mom and Dad.",
  ]);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (needsFix()) return;
    setProblem(null);
    setSaving(true);
    try {
      const { plan } = await call(
        api.plans.$post({ json: { name: name.trim(), personName: personName.trim(), currency } }),
      );
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      showToast({ message: `Made ${plan.name}, in ${currencyName(plan.currency)}.` });
      void navigate({ to: "/plans/$planId", params: { planId: plan.id } });
    } catch (error) {
      setProblem(errorMessage(error));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <Field label="Plan name" value={name} onChange={setName} placeholder="Mom and Dad's plan" />
      <Field label="Whose money it tracks" value={personName} onChange={setPersonName} placeholder="Mom and Dad" />
      <ChoiceSelect
        label="Currency"
        value={currency}
        onChange={setCurrency}
        options={currencyChoices()}
        description="Can't change once the plan has transactions, assigned money, targets or a bank link."
      />
      <Problem message={problem} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button saves type="submit" variant="primary" isDisabled={saving}>
          Make plan
        </Button>
      </div>
    </form>
  );
}
