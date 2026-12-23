import { createFileRoute } from "@tanstack/react-router";
import { DEFAULT_TIME_ZONE } from "../../domain/months";
import { usePageTitle } from "../lib/pageTitle";
import { PlanSettingsContext } from "../lib/planSettings";
import { type ReactNode, useState } from "react";
import { cents } from "../../domain/money";
import { Button } from "../ui/Button";
import { CategoryChip, SharedToggle } from "../ui/Chips";
import { ClearedToggle } from "../ui/ClearedToggle";
import { Coin } from "../ui/Coin";
import { CountBadge } from "../ui/CountBadge";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { Panel, rowRule } from "../ui/Panel";
import { Slot } from "../ui/Slot";

export const Route = createFileRoute("/components")({
  component: ComponentsPage,
});

/** Every token and component in both themes, for checking a change before it goes into a screen. */
function ComponentsPage() {
  usePageTitle("Components");
  return (
    // The specimens show a plan in Canadian dollars.
    <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: DEFAULT_TIME_ZONE }}>
      <main className="grid min-h-dvh lg:grid-cols-2">
        <Specimen theme="light" />
        <Specimen theme="dark" />
      </main>
    </PlanSettingsContext.Provider>
  );
}

const swatches = [
  ["Ink", "bg-ink"],
  ["Slate", "bg-slate"],
  ["Mist", "bg-mist"],
  ["Chalk", "bg-chalk"],
  ["Raised", "bg-raised"],
  ["Nav", "bg-nav"],
  ["Track", "bg-track"],
  ["Night", "bg-night"],
  ["Marigold", "bg-marigold"],
  ["Well", "bg-well"],
  ["Sage", "bg-sage"],
  ["Deep sage", "bg-sage-deep"],
  ["Brick", "bg-brick"],
  ["Negative", "bg-negative"],
  ["Inflow", "bg-inflow"],
  ["Approve", "bg-approve"],
  ["Needs", "bg-needs"],
  ["Wheat", "bg-wheat"],
] as const;

const categories = [
  { name: "Groceries", available: -3842, funded: 0 },
  { name: "Dining out", available: 6380, funded: 0.26 },
  { name: "Household", available: 6501, funded: 0.65 },
  { name: "Health", available: 2162, funded: 0.14 },
  { name: "Car insurance", available: 54000, funded: 1 },
  { name: "Rent", available: 0, funded: 0 },
] as const;

const accounts = [
  { name: "RBC chequing", balance: 421218, toApprove: 2 },
  { name: "Wealthsimple cash", balance: 294000, toApprove: 0 },
  { name: "Scotiabank Visa", balance: -128455, toApprove: 3 },
  { name: "BMO Mastercard", balance: -64210, toApprove: 1 },
] as const;

function Specimen({ theme }: { theme: "light" | "dark" }) {
  const [dropping, setDropping] = useState(false);
  return (
    <div className={cx(`theme-${theme}`, "flex flex-col gap-6 bg-mist px-8 py-7 text-ink")}>
      <header>
        <h1 className="text-hero font-bold">{theme === "light" ? "Light" : "Dark"}</h1>
        <p className="mt-1 text-slate">
          Allot follows the system setting. This side forces the {theme} theme.
        </p>
      </header>

      <Section title="Colours">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2.5">
          {swatches.map(([name, bg]) => (
            <div key={name} className="flex flex-col gap-1 text-small">
              <span className={cx("h-10 rounded-control shadow-[inset_0_0_0_1px_var(--color-rule)]", bg)} />
              <span className="font-semibold">{name}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Type">
        <div className="flex flex-col gap-2">
          <span className="font-display text-hero font-bold">December</span>
          <Money amount={cents(-128455)} tone="balance" className="font-display text-amount font-extrabold" />
          <span className="font-display text-title font-bold">Everyday</span>
          <span className="font-display text-subtitle font-bold">3 new from TD to approve</span>
          <p className="max-w-[60ch] text-body">
            Give the $412.00 a job before spending it.
          </p>
          <p className="text-small text-slate">Synced from TD at 9:42 a.m. Interac e-Transfer from Ilona, $101.10.</p>
        </div>
      </Section>

      <Section title="Coin">
        <div className="flex flex-wrap items-center gap-5">
          <Coin amount={cents(41200)} />
          <Coin amount={cents(0)} size="small" dropping={dropping} onDropped={() => setDropping(false)} />
          <Coin amount={cents(-5000)} size="small" />
          <Button size="small" isDisabled={dropping} onPress={() => setDropping(true)}>
            Play the coin drop
          </Button>
        </div>
      </Section>

      <Section title="Slots">
        <Panel>
          {categories.map((c) => (
            <div key={c.name} className={cx("flex min-h-10 items-center justify-between gap-4", rowRule())}>
              <span className="font-medium">{c.name}</span>
              <Slot available={cents(c.available)} funded={c.funded} />
            </div>
          ))}
        </Panel>
      </Section>

      <Section title="Amounts">
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <Labelled label="Balance">
            <Money amount={cents(-128455)} tone="balance" className="font-semibold" />
          </Labelled>
          <Labelled label="Inflow">
            <Money amount={cents(150000)} tone="flow" className="font-semibold" />
          </Labelled>
          <Labelled label="Outflow">
            <Money amount={cents(-8417)} tone="flow" className="font-semibold" />
          </Labelled>
          <Labelled label="Plain">
            <Money amount={cents(1190884)} className="font-semibold" />
          </Labelled>
        </div>
      </Section>

      <Section title="Buttons">
        <div className="flex flex-wrap gap-2.5">
          <Button variant="primary">Assign $412.00</Button>
          <Button>Cover Groceries, $38.42 over</Button>
          <Button variant="outline" size="small">
            Approve
          </Button>
          <Button variant="quiet">Add an account</Button>
          <Button variant="primary" isDisabled>
            Approve 1 transaction
          </Button>
        </div>
        <Panel tone="dark" className="mt-3">
          <h3 className="text-subtitle font-bold">Settle up with Riley</h3>
          <p className="mt-1 mb-3 text-small text-on-night-muted">Riley owes you $123.45 for shared spending since Nov 15.</p>
          <Button variant="coin" size="small">
            Review 7 shared transactions
          </Button>
        </Panel>
      </Section>

      <Section title="Approving">
        <Panel tone="approve">
          <div className="mb-1.5 flex items-center justify-between gap-3">
            <h3 className="text-subtitle font-bold">3 new from TD to approve</h3>
            <Button variant="primary" size="small">
              Approve 2 transactions
            </Button>
          </div>
          <ApproveRow payee="Save-On-Foods" category="Groceries" amount={-8417} shared />
          <ApproveRow payee="Netflix" category={null} amount={-1899} />
        </Panel>
      </Section>

      <Section title="Cleared">
        <Panel className="flex items-center gap-6">
          <Labelled label="Not cleared">
            <ClearedToggle cleared="uncleared" />
          </Labelled>
          <Labelled label="Cleared">
            <ClearedToggle cleared="cleared" />
          </Labelled>
          <Labelled label="Reconciled">
            <ClearedToggle cleared="reconciled" />
          </Labelled>
        </Panel>
      </Section>

      <Section title="Accounts">
        <Panel className="flex flex-col">
          {accounts.map((a) => (
            <div key={a.name} className={cx("flex min-h-11 items-center gap-3", rowRule())}>
              <span className="flex-1 font-semibold">{a.name}</span>
              <Money amount={cents(a.balance)} tone="balance" className="font-semibold" />
              <span className="w-6">
                <CountBadge count={a.toApprove} noun={["transaction to approve", "transactions to approve"]} />
              </span>
            </div>
          ))}
        </Panel>
      </Section>
    </div>
  );
}

function ApproveRow({
  payee,
  category,
  amount,
  shared = false,
}: {
  payee: string;
  category: string | null;
  amount: number;
  shared?: boolean;
}) {
  return (
    <div className={cx("flex min-h-12 flex-wrap items-center gap-2 py-1.5", rowRule("approve"))}>
      <span className="min-w-32 flex-1 font-semibold">{payee}</span>
      <CategoryChip category={category} />
      <SharedToggle surface="approve" defaultSelected={shared} />
      <Money amount={cents(amount)} tone="flow" className="w-20 text-right font-bold" />
      <Button variant="outline" size="small" isDisabled={category === null}>
        Approve
      </Button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-title font-bold">{title}</h2>
      {children}
    </section>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex flex-col">
      <span className="text-small text-slate">{label}</span>
      {children}
    </span>
  );
}
