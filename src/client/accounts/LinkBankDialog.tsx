import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button as AriaButton, Label, ListBox, ListBoxItem, Select, SelectValue } from "react-aria-components";
import { addDays, dayLabel } from "../../domain/dates";
import { currencyName } from "../../domain/currency";
import { cents, formatMoney } from "../../domain/money";
import {
  type LinkedBankAccount,
  completeFakeLink,
  completeLink,
  createAccount,
  feedAccount,
  providersQuery,
  refreshAfterBackgroundSync,
  startLink,
  syncFailed,
  suggestedKind,
  syncNow,
  syncSummary,
} from "../lib/connections";
import { errorMessage } from "../lib/errorMessage";
import { forgetLinkSession, openPlaidLink, rememberLinkSession } from "../lib/plaidLink";
import { type AccountSummary, accountsQuery, planKeys } from "../lib/plan";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { Money } from "../ui/Money";
import { Popover } from "../ui/Popover";
import { compactInputClass, inputClass, labelClass } from "../ui/fieldStyles";
import { DateField } from "./fields";
import { accountKindOptions } from "./KindSelect";

/** What a bank account feeds: nothing, a new account, or an existing one by ID. */
export type Feed = "skip" | "new" | (string & {});

export interface Linked {
  connectionId: string;
  institutionName: string;
  accounts: LinkedBankAccount[];
}

/**
 * Links a bank (technical design §9): Plaid Link, then what each of the bank's accounts feeds. In
 * development the Fake bank is offered too, standing in for Plaid (§9.5).
 */
export function LinkBankDialog({
  planId,
  forAccount,
  isOpen,
  onClose,
}: {
  planId: string;
  /** The account it was opened from, which the bank's closest match is set to feed. */ forAccount?: AccountSummary;
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <AppDialog
      isOpen={isOpen}
      onClose={onClose}
      title={forAccount ? `Link ${forAccount.name} to a bank` : "Link a bank"}
      size="medium"
    >
      <LinkFlow planId={planId} forAccount={forAccount} onClose={onClose} />
    </AppDialog>
  );
}

function LinkFlow({
  planId,
  forAccount,
  onClose,
}: {
  planId: string;
  forAccount: AccountSummary | undefined;
  onClose: () => void;
}) {
  const providers = useQuery(providersQuery(planId));
  const [linked, setLinked] = useState<Linked | null>(null);
  const [bankToday, setBankToday] = useState<string | null>(null);
  const realToday = useToday();

  if (providers.isPending) return <p className="text-slate">Opening the link…</p>;
  const available = providers.data?.providers ?? [];
  if (providers.isError || available.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <p>
          {providers.isError
            ? providers.error.message
            : "Bank syncing isn't set up. You can still enter transactions or import a file from your bank."}
        </p>
        <div className="flex justify-end">
          <Button onPress={onClose}>Close</Button>
        </div>
      </div>
    );
  }
  if (linked)
    return (
      <ChooseFeeds
        planId={planId}
        linked={linked}
        forAccount={forAccount}
        bankToday={bankToday ?? realToday}
        onClose={onClose}
      />
    );

  return (
    <div className="flex flex-col gap-5">
      {available.includes("plaid") && <PlaidStart planId={planId} onLinked={setLinked} />}
      {available.includes("fake") && (
        <FakeStart
          planId={planId}
          onLinked={(result, today) => {
            setBankToday(today);
            setLinked(result);
          }}
        />
      )}
      <div className="flex justify-end">
        <Button onPress={onClose}>Close</Button>
      </div>
    </div>
  );
}

/** Opens Plaid Link. An OAuth bank leaves for its own site and finishes on /plaid/oauth instead. */
function PlaidStart({ planId, onLinked }: { planId: string; onLinked: (linked: Linked) => void }) {
  const [step, setStep] = useState<"idle" | "opening" | "linking">("idle");
  const [problem, setProblem] = useState<string | null>(null);

  async function open() {
    setStep("opening");
    setProblem(null);
    try {
      const session = await startLink(planId, "plaid");
      rememberLinkSession({ planId, token: session.token, purpose: { kind: "new" } });
      const outcome = await openPlaidLink(session.token);
      if (outcome.kind === "exit") {
        forgetLinkSession();
        if (outcome.message) setProblem(outcome.message);
        return;
      }
      setStep("linking");
      const result = await completeLink(planId, "plaid", outcome.publicToken, outcome);
      forgetLinkSession();
      onLinked(result);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setStep("idle");
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-slate">You sign in through Plaid. Allot gets read-only access and never sees your password.</p>
      <div>
        <Button variant="primary" isDisabled={step !== "idle"} onPress={() => void open()}>
          {step === "opening" ? "Opening Plaid…" : step === "linking" ? "Linking…" : "Sign in to a bank"}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
    </div>
  );
}

function FakeStart({ planId, onLinked }: { planId: string; onLinked: (linked: Linked, today: string) => void }) {
  const session = useQuery({
    queryKey: ["link-session", planId, "fake"],
    queryFn: () => startLink(planId, "fake"),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const [linking, setLinking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const realToday = useToday();
  const bankToday = session.data?.today ?? realToday;

  async function choose(institutionId: string) {
    setLinking(institutionId);
    setProblem(null);
    try {
      onLinked(await completeFakeLink(planId, institutionId), bankToday);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setLinking(null);
    }
  }

  if (session.isPending) return <p className="text-slate">Opening the Fake bank…</p>;
  if (session.isError)
    return (
      <p role="alert" className="text-negative">
        {session.error.message}
      </p>
    );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-slate">
        The Fake bank stands in for real banks in development. Its transactions are made up, and its clock is at{" "}
        {dayLabel(bankToday, realToday)}.
      </p>
      <ul className="grid gap-2 sm:grid-cols-2" aria-label="Fake banks">
        {session.data.institutions?.map((institution) => (
          <li key={institution.id}>
            <Button
              className="w-full justify-start"
              isDisabled={linking !== null}
              onPress={() => void choose(institution.id)}
            >
              {linking === institution.id ? `Linking ${institution.name}…` : institution.name}
            </Button>
          </li>
        ))}
      </ul>
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * What each bank account feeds to begin with: only the account the dialog was opened from; else the one
 * account from YNAB of its type that no bank feeds yet; else a new one.
 */
function startingFeeds(
  accounts: LinkedBankAccount[],
  forAccount: AccountSummary | undefined,
  open: AccountSummary[],
): Record<string, Feed> {
  const usable = accounts.filter((a) => !a.otherCurrency);
  const match =
    forAccount &&
    (usable.find((a) => suggestedKind(a.type, a.subtype) === forAccount.kind) ??
      (usable.length === 1 ? usable[0] : undefined));
  const fromYnab = (a: LinkedBankAccount) => {
    const kind = suggestedKind(a.type, a.subtype);
    const fits = open.filter((o) => o.bankFrom !== null && o.kind === kind);
    const alone = usable.filter((u) => suggestedKind(u.type, u.subtype) === kind).length === 1;
    return fits.length === 1 && alone ? fits[0]!.id : "new";
  };
  return Object.fromEntries(
    accounts.map((a) => [
      a.connectionAccountId,
      a.otherCurrency ? "skip" : !forAccount ? fromYnab(a) : a === match ? forAccount.id : "skip",
    ]),
  );
}

export function ChooseFeeds({
  planId,
  linked,
  forAccount,
  bankToday,
  onClose,
}: {
  planId: string;
  linked: Linked;
  forAccount?: AccountSummary | undefined;
  bankToday: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const accounts = useQuery(accountsQuery(planId));
  const open = accounts.data?.accounts.filter((a) => !a.closed) ?? [];
  const [chosen, setChosen] = useState<Record<string, Feed>>({});
  const feeds = { ...startingFeeds(linked.accounts, forAccount, open), ...chosen };
  const [from, setFrom] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const used = linked.accounts.filter((a) => feeds[a.connectionAccountId] !== "skip");
  const taken = new Set(Object.values(feeds).filter((f) => f !== "skip" && f !== "new"));

  async function save() {
    setSaving(true);
    setProblem(null);
    try {
      for (const bank of used) {
        const feed = feeds[bank.connectionAccountId] ?? "new";
        if (feed === "new") {
          // The bank's balance today starts the account; transactions come from tomorrow, so none counts twice.
          const kind = suggestedKind(bank.type, bank.subtype);
          const option = accountKindOptions.find((k) => k.id === kind);
          const created = await createAccount(planId, {
            name: bank.name,
            kind,
            onBudget: option?.budget ?? false,
            startingBalance: bank.balanceCurrent ?? 0,
            date: bankToday,
          });
          await feedAccount(planId, bank.connectionAccountId, created.value.id, addDays(bankToday, 1));
        } else {
          await feedAccount(planId, bank.connectionAccountId, feed, from[bank.connectionAccountId] ?? bankToday);
        }
      }
      const result = await syncNow(planId, linked.connectionId);
      showToast({ message: syncSummary(linked.institutionName, result), tone: syncFailed(result) ? "error" : "info" });
      if (result.background) refreshAfterBackgroundSync(queryClient, planId);
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSaving(false);
      void queryClient.invalidateQueries({ queryKey: planKeys.all(planId) });
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-slate">
        {linked.institutionName} is linked. Choose where each bank account's transactions go. New accounts start at the
        bank's balance on {dayLabel(bankToday, bankToday)}.
      </p>
      <ul className="flex flex-col gap-3" aria-label={`${linked.institutionName} accounts`}>
        {linked.accounts.map((bank) => {
          const feed = feeds[bank.connectionAccountId] ?? "new";
          // An account from YNAB: Allot knows where YNAB's data ends, so there's no date to choose.
          const takesOver = open.find((a) => a.id === feed)?.bankFrom ?? null;
          return (
            <li key={bank.connectionAccountId} className="flex flex-col gap-2 rounded-control bg-raised/50 p-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-semibold">
                  {bank.name}
                  {bank.mask && <span className="ml-2 text-small font-normal text-slate">ending {bank.mask}</span>}
                </span>
                {bank.balanceCurrent !== null && (
                  <BankBalance amount={bank.balanceCurrent} otherCurrency={bank.otherCurrency} className="text-small" />
                )}
              </div>
              {bank.otherCurrency ? (
                <OtherCurrencyNote code={bank.otherCurrency} />
              ) : (
                <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
                  <FeedSelect
                    label={`Where ${bank.name} transactions go`}
                    value={feed}
                    onChange={(next) => setChosen((all) => ({ ...all, [bank.connectionAccountId]: next }))}
                    options={[
                      { id: "new", name: `A new account, ${bank.name}` },
                      ...open.filter((a) => a.id === feed || !taken.has(a.id)).map((a) => ({ id: a.id, name: a.name })),
                      { id: "skip", name: "Don't use" },
                    ]}
                  />
                  {feed !== "new" && feed !== "skip" && !takesOver && (
                    <DateField
                      label="Transactions from"
                      value={from[bank.connectionAccountId] ?? bankToday}
                      onChange={(date) => setFrom((all) => ({ ...all, [bank.connectionAccountId]: date }))}
                    />
                  )}
                  {takesOver && (
                    <p className="text-small text-slate sm:col-span-2">
                      From {dayLabel(takesOver, bankToday)}, matched with what came from YNAB.
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-small text-slate">Transactions you already entered are matched, not added again.</p>
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose} isDisabled={saving}>
          Not now
        </Button>
        <Button
          variant="primary"
          onPress={() => void save()}
          isDisabled={saving || used.length === 0 || accounts.isPending}
        >
          {saving ? "Syncing…" : used.length === 1 ? "Link 1 account" : `Link ${used.length} accounts`}
        </Button>
      </div>
    </div>
  );
}

/** A bank's balance. One in another currency is shown with its code, never as the plan's money. */
export function BankBalance({
  amount,
  otherCurrency,
  className,
}: {
  amount: number;
  otherCurrency: string | null;
  className?: string;
}) {
  if (!otherCurrency) return <Money amount={cents(amount)} tone="balance" className={className} />;
  return (
    <span
      className={cx("tabular-nums text-slate", className)}
    >{`${formatMoney(cents(amount), otherCurrency)} ${otherCurrency}`}</span>
  );
}

/** Why a bank account in another currency can't feed an Allot account (product plan §11). */
export function OtherCurrencyNote({ code }: { code: string }) {
  return <p className="text-small text-slate">In {currencyName(code)}, so it can't be used in this plan.</p>;
}

export function FeedSelect({
  label,
  value,
  onChange,
  options,
  compact = false,
}: {
  label: string;
  /** A shorter field without its label on show, for a row. */ compact?: boolean;
  value: Feed;
  onChange: (value: Feed) => void;
  options: { id: string; name: string }[];
}) {
  return (
    <Select
      selectedKey={value}
      onSelectionChange={(key) => onChange(String(key))}
      className="flex min-w-0 flex-col gap-1"
    >
      <Label className={compact ? "sr-only" : labelClass}>{compact ? label : "Transactions go to"}</Label>
      <AriaButton
        aria-label={label}
        className={cx(
          compact ? compactInputClass : inputClass,
          "flex items-center justify-between gap-2 text-left data-focus-visible:border-ink",
        )}
      >
        <SelectValue className="truncate">{({ selectedText }) => selectedText}</SelectValue>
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
        className="w-(--trigger-width) min-w-[260px] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none"
      >
        <ListBox items={options} className="max-h-[320px] overflow-y-auto outline-none">
          {(o) => (
            <ListBoxItem
              id={o.id}
              textValue={o.name}
              className="flex min-h-10 cursor-default items-center rounded-tab px-2.5 outline-none data-focused:bg-nav data-hovered:bg-nav data-selected:font-semibold"
            >
              {o.name}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
