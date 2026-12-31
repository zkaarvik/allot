/** What a new plan needs before its money can be assigned: accounts and categories, or a whole plan from YNAB. */
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { AddAccountDialog } from "../accounts/AddAccountDialog";
import { LinkBankDialog } from "../accounts/LinkBankDialog";
import { NAME_MAX } from "../../domain/limits";
import { providersQuery } from "../lib/connections";
import { errorMessage } from "../lib/errorMessage";
import { useCategoryWrites } from "../lib/manage";
import { accountsQuery, type MonthView } from "../lib/plan";
import { planStarted } from "../lib/planStarted";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { LimitReached } from "../ui/LimitReached";
import { Problem } from "../ui/Problem";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { inputClass } from "../ui/fieldStyles";
import { Tick } from "../ui/icons";
import { OwnCategories } from "./OwnCategories";
import { type OwnGroup, startingGroups } from "./ownGroups";
import { chosenGroups, STARTER_GROUPS, type StarterGroup } from "./starterCategories";

interface GettingStartedProps {
  planId: string;
  /** All of the plan's groups, hidden ones too. */
  groups: MonthView["groups"];
}

/** Shown until the plan has an account and a category. After that, the money waiting says what to do next. */
export function GettingStarted({ planId, groups }: GettingStartedProps) {
  const accounts = useQuery(accountsQuery(planId));
  const navigate = useNavigate();
  const [open, setOpen] = useState<"account" | "bank" | "categories" | "own" | null>(null);
  /** What's typed under "Add your own", kept when the dialog closes without adding it. */
  const [own, setOwn] = useState<OwnGroup[] | null>(null);
  /** The list under "Choose categories", with its changed names and ticks, kept in the same way. */
  const [listed, setListed] = useState(STARTER_GROUPS);
  const hasCategories = groups.some((g) => g.categories.length > 0);
  const close = () => setOpen(null);
  const ownGroups = groups.filter((g) => !g.system && !g.hidden);
  const openOwn = () => {
    setOwn((typed) => typed ?? startingGroups(ownGroups));
    setOpen("own");
  };

  // The dialogs stay mounted below, so the one that finishes the last step can close by itself.
  const count = accounts.data?.accounts.length ?? 0;
  const needed = !accounts.isPending && !planStarted(accounts.isError ? undefined : accounts.data.accounts, groups);
  // Only for its own button: a plan that's under way would ask for nothing, and seem to be missing it offline.
  const providers = useQuery({ ...providersQuery(planId), enabled: needed });
  const begun = count > 0 || hasCategories;
  const importButton = (variant: "primary" | "quiet") => (
    <Button
      variant={variant}
      size="small"
      onPress={() => void navigate({ to: "/plans/$planId/import", params: { planId } })}
    >
      Import from YNAB
    </Button>
  );
  return (
    <>
      {needed && (
        <Panel aria-labelledby="getting-started" className="flex flex-col gap-4 py-5">
          <h2 id="getting-started" className="font-display text-title font-bold">
            Get this plan started
          </h2>
          {!begun && (
            <section
              aria-labelledby="from-ynab"
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-control bg-nav px-4 py-3"
            >
              <div className="min-w-0 flex-1 basis-[260px]">
                <h3 id="from-ynab" className="font-display text-subtitle font-bold">
                  Moving from YNAB?
                </h3>
                <p>Bring your accounts, categories and whole history. You can keep using YNAB while you try Allot.</p>
              </div>
              {importButton("primary")}
            </section>
          )}
          {!begun && <h3 className="font-display text-subtitle font-bold">Or start fresh</h3>}
          <ol className="flex flex-col gap-5">
            <Step
              number={1}
              title="Accounts"
              done={count > 0}
              about={
                count > 0
                  ? count === 1
                    ? "1 account added."
                    : `${count} accounts added.`
                  : "Add the accounts your money is in, with their balances."
              }
            >
              <Button
                saves
                variant={hasCategories ? "primary" : "secondary"}
                size="small"
                onPress={() => setOpen("account")}
              >
                {count > 0 ? "Add another account" : "Add an account"}
              </Button>
              {(providers.data?.providers.length ?? 0) > 0 && (
                <Button saves size="small" onPress={() => setOpen("bank")} className="max-sm:hidden">
                  Link a bank
                </Button>
              )}
            </Step>
            <Step
              number={2}
              title="Categories"
              done={hasCategories}
              about={hasCategories ? null : "Choose what your money is for from a list, or add your own."}
            >
              {!hasCategories && (
                <>
                  <Button
                    saves
                    variant={count > 0 ? "primary" : "secondary"}
                    size="small"
                    onPress={() => setOpen("categories")}
                  >
                    Choose categories
                  </Button>
                  <Button saves size="small" onPress={openOwn}>
                    Add your own
                  </Button>
                </>
              )}
            </Step>
          </ol>
          {begun && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-rule pt-4">
              <p className="text-slate">
                Moving from YNAB? You can still import your plan, which replaces what's here.
              </p>
              {importButton("quiet")}
            </div>
          )}
        </Panel>
      )}
      <AddAccountDialog planId={planId} isOpen={open === "account"} onClose={close} />
      <LinkBankDialog planId={planId} isOpen={open === "bank"} onClose={close} />
      <AppDialog isOpen={open === "categories"} onClose={close} title="Choose categories" size="medium">
        <StarterCategories
          planId={planId}
          groups={listed}
          onChange={setListed}
          inPlan={ownGroups}
          onAdded={() => {
            setListed(STARTER_GROUPS);
            close();
          }}
          onClose={close}
        />
      </AppDialog>
      <AppDialog isOpen={open === "own"} onClose={close} title="Add your own categories" size="medium">
        {own && (
          <OwnCategories
            planId={planId}
            groups={own}
            onChange={setOwn}
            onAdded={() => {
              setOwn(null);
              close();
            }}
            onClose={close}
          />
        )}
      </AppDialog>
    </>
  );
}

function Step({
  number,
  title,
  about,
  done,
  children,
}: {
  number: number;
  title: string;
  about: string | null;
  done: boolean;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-3">
      <span
        className={cx(
          "grid size-7 flex-none place-items-center rounded-full font-display font-bold",
          done ? "bg-sage-deep text-ink" : "bg-nav text-ink",
        )}
      >
        {done ? (
          <>
            <Tick className="size-4" />
            <span className="sr-only">Added</span>
          </>
        ) : (
          number
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <h3 className="font-display text-subtitle leading-7 font-bold">{title}</h3>
          {about && <p className="text-slate">{about}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 empty:hidden">{children}</div>
      </div>
    </li>
  );
}

/** The starter list: tick what to add, and change any name first. */
function StarterCategories({
  planId,
  groups,
  onChange,
  inPlan,
  onAdded,
  onClose,
}: {
  planId: string;
  /** Kept by whoever opens the dialog, so closing it by accident doesn't lose what was changed. */
  groups: readonly StarterGroup[];
  onChange: (groups: readonly StarterGroup[]) => void;
  /** The plan's own groups, which categories for a group of the same name go in. */
  inPlan: MonthView["groups"];
  onAdded: () => void;
  onClose: () => void;
}) {
  const writes = useCategoryWrites(planId);
  const [problem, setProblem] = useState<string | null>(null);
  /** The ticked category that needs a name. Each try to add makes a new one, so the focus goes back to it. */
  const [unnamed, setUnnamed] = useState<{ at: number; index: number } | null>(null);
  const unnamedRow = useRef<HTMLLIElement>(null);
  const unnamedId = useId();
  const limitId = useId();
  const chosen = chosenGroups(groups, inPlan);
  const count = chosen.reduce((n, g) => n + g.categories.length, 0);

  // The list can be taller than the window, so the field and what's wrong with it are brought into view together.
  useEffect(() => {
    if (!unnamed) return;
    unnamedRow.current?.querySelector<HTMLElement>("[data-invalid]")?.focus();
    unnamedRow.current?.scrollIntoView({ block: "nearest" });
  }, [unnamed]);

  const change = (at: number, index: number, to: Partial<{ name: string; ticked: boolean }>) => {
    if (unnamed?.at === at && unnamed.index === index) setUnnamed(null);
    onChange(
      groups.map((g, i) =>
        i === at ? { ...g, categories: g.categories.map((c, j) => (j === index ? { ...c, ...to } : c)) } : g,
      ),
    );
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    for (const [at, group] of groups.entries()) {
      const index = group.categories.findIndex((c) => c.ticked && c.name.trim() === "");
      if (index >= 0) return setUnnamed({ at, index });
    }
    try {
      await writes.addMany.run(chosen);
      onAdded();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <p className="text-slate">Names can be changed here or later.</p>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {groups.map((group, at) => (
          <fieldset key={group.name} className="min-w-0">
            <legend className="mb-1.5 font-display text-subtitle font-bold">{group.name}</legend>
            <ul className="flex flex-col gap-1">
              {group.categories.map((category, index) => {
                const needsName = unnamed?.at === at && unnamed.index === index;
                return (
                  <li key={index} ref={needsName ? unnamedRow : undefined} className="scroll-my-4">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        isSelected={category.ticked}
                        onChange={(ticked) => change(at, index, { ticked })}
                        className="flex-none gap-0!"
                      >
                        <span className="sr-only">Add {category.name}</span>
                      </Checkbox>
                      <input
                        aria-label={`Name for ${STARTER_GROUPS[at]?.categories[index]?.name}`}
                        aria-invalid={needsName || undefined}
                        aria-describedby={
                          needsName
                            ? unnamedId
                            : category.name.length >= NAME_MAX
                              ? `${limitId}-${at}-${index}`
                              : undefined
                        }
                        data-invalid={needsName || undefined}
                        value={category.name}
                        maxLength={NAME_MAX}
                        autoComplete="off"
                        // Changing a name means wanting the category.
                        onChange={(event) => change(at, index, { name: event.target.value, ticked: true })}
                        className={cx(inputClass, !category.ticked && "text-slate")}
                      />
                    </div>
                    <LimitReached value={category.name} id={`${limitId}-${at}-${index}`} />
                    {needsName && (
                      <div id={unnamedId} className="py-1">
                        <Problem message="Give every ticked category a name, or untick it." />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        ))}
      </div>
      <Problem message={problem} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button saves type="submit" variant="primary" isDisabled={count === 0 || writes.addMany.pending}>
          {count === 1 ? "Add 1 category" : `Add ${count} categories`}
        </Button>
      </div>
    </form>
  );
}
