/**
 * The first screen for someone Cloudflare Access let in whose email is new to Allot (technical design §5).
 * The first person also chooses the household's country and time zone; everyone after them joins it.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { ApiError, api, call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { usePageTitle } from "../lib/pageTitle";
import { meQuery, type SetupView, setupQuery } from "../lib/queries";
import { useProblem } from "../lib/useProblem";
import { countryChoices, currencyChoices, timeZoneChoices } from "../settings/choices";
import { Button } from "../ui/Button";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { Field } from "../ui/Field";
import { Logo } from "../ui/Logo";
import { Panel } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { browserTimeZone, countryOf, currencyIn, missingFrom, NEW_PLAN, startingPlan } from "./defaults";

/** `onMade` gets the plan to open, before the home page finds the person in Allot. */
export function SetupScreen({ onMade }: { onMade: (planId: string) => void }) {
  usePageTitle("Set up your plan");
  const setup = useQuery(setupQuery);
  return (
    <main className="mx-auto flex max-w-[480px] flex-col gap-5 px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-16 sm:pt-16">
      <Logo />
      {setup.isPending ? (
        <Panel aria-busy="true" className="h-[360px]" />
      ) : setup.isError ? (
        <Panel>
          <p className="text-negative">{setup.error.message}</p>
          <Button className="mt-3" onPress={() => void setup.refetch()}>
            Try again
          </Button>
        </Panel>
      ) : (
        <SetupForm setup={setup.data} onMade={onMade} />
      )}
    </main>
  );
}

const list = (names: string[]) => new Intl.ListFormat("en-CA").format(names);

function SetupForm({ setup: { email, joining }, onMade }: { setup: SetupView; onMade: (planId: string) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const waitingPlans = joining?.plans ?? [];
  const [planId, setPlanId] = useState(() => startingPlan(waitingPlans));
  // Until they're changed, the plan's name follows the person's, and its currency the country.
  const [chosenPlanName, setPlanName] = useState<string | null>(null);
  const [chosenCurrency, setCurrency] = useState<string | null>(null);
  const [timeZone, setTimeZone] = useState(() => browserTimeZone());
  const [bankCountry, setBankCountry] = useState(() => countryOf(timeZone));
  const [saving, setSaving] = useState(false);

  const planName = chosenPlanName ?? (name.trim() ? `${name.trim()}'s plan` : "");
  const currency = chosenCurrency ?? joining?.currency ?? currencyIn(bankCountry);
  const { problem, setProblem, needsFix } = useProblem(() => [missingFrom({ name, planId, planName })]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (needsFix() || planId === null) return;
    setProblem(null);
    setSaving(true);
    try {
      const made = await call(
        api.setup.$post({
          json: {
            name: name.trim(),
            plan: planId === NEW_PLAN ? { name: planName.trim(), currency } : { id: planId },
            household: { bankCountry, timeZone },
          },
        }),
      );
      onMade(made.planId);
      await queryClient.resetQueries({ queryKey: meQuery.queryKey });
    } catch (error) {
      // Set up in another tab, or sent twice: the plan is there to open.
      if (error instanceof ApiError && error.code === "already_set_up")
        return queryClient.resetQueries({ queryKey: meQuery.queryKey });
      setProblem(errorMessage(error));
      setSaving(false);
    }
  }

  return (
    <Panel className="py-5">
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
        <div>
          <h1 className="font-display text-hero font-bold">Set up your plan</h1>
          <p className="mt-1 text-slate">
            Signed in as <span className="break-all">{email}</span>.
            {joining &&
              joining.people.length > 0 &&
              ` You're joining ${list(joining.people)}. Everyone here can open every plan.`}
          </p>
        </div>
        <p>You can import from YNAB on the next screen.</p>
        <Field label="Your name" value={name} onChange={setName} />
        {waitingPlans.length > 0 && (
          <>
            <p className="rounded-control bg-approve px-3 py-2.5 break-words">
              {waitingPlans.length === 1
                ? `${waitingPlans[0]!.name} is waiting for someone. If ${waitingPlans[0]!.name} is yours, choose it.`
                : `${list(waitingPlans.map((p) => p.name))} are waiting for someone. If one of them is yours, choose it.`}
            </p>
            <ChoiceSelect
              label="Your plan"
              value={planId ?? ""}
              onChange={(id) => {
                setPlanId(id);
                setProblem(null);
              }}
              placeholder="Choose a plan"
              options={[
                ...waitingPlans.map((p) => ({ id: p.id, name: p.name })),
                { id: NEW_PLAN, name: "Make a new plan" },
              ]}
            />
          </>
        )}
        {planId === NEW_PLAN && (
          <>
            <Field label="Plan name" value={planName} onChange={setPlanName} />
            <ChoiceSelect
              label="Currency"
              value={currency}
              onChange={setCurrency}
              options={currencyChoices()}
              description="Can't change once the plan has transactions, assigned money, targets or a bank link. To import from YNAB, choose your YNAB plan's currency."
            />
          </>
        )}
        {!joining && (
          <>
            <ChoiceSelect
              label="Country your banks are in"
              value={bankCountry}
              onChange={setBankCountry}
              options={countryChoices()}
            />
            <ChoiceSelect
              label="Time zone"
              value={timeZone}
              onChange={setTimeZone}
              options={timeZoneChoices(timeZone, bankCountry)}
            />
          </>
        )}
        <Problem message={problem} />
        <Button saves type="submit" variant="primary" isDisabled={saving} className="self-end">
          {planId === null ? "Set up plan" : planId === NEW_PLAN ? "Make plan" : "Open plan"}
        </Button>
      </form>
    </Panel>
  );
}
