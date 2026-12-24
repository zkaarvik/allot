/**
 * Payee rules (product plan §5.4): bank text a rule looks for, the payee name it gives, and the
 * category. Rules are added here or while approving, and can be made from the plan's history.
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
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
import { plural } from "../../domain/words";
import { CategoryPicker } from "../accounts/fields";
import { usePageTitle } from "../lib/pageTitle";
import { categoriesQuery, type CategoryGroup } from "../lib/register";
import { matchWords, type Rule, type RuleBody, type RuleMatch, rulesQuery, useRuleWrites } from "../lib/rules";
import { usePlanPair } from "../lib/sharing";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { OpenRow } from "../ui/OpenRow";
import { RowForm } from "../ui/RowForm";
import { SettingsHeader } from "../ui/SettingsHeader";
import { cx } from "../ui/cx";
import { Panel } from "../ui/Panel";
import { Popover } from "../ui/Popover";
import { inputClass, labelClass } from "../ui/fieldStyles";

export function RulesScreen({ planId }: { planId: string }) {
  usePageTitle("Payee rules");
  const rules = useQuery(rulesQuery(planId));
  const categories = useQuery(categoriesQuery(planId));
  const writes = useRuleWrites(planId);
  const sharing = usePlanPair(planId) !== null;
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");

  const groups = useMemo(() => categories.data?.groups ?? [], [categories.data]);
  const categoryName = useMemo(() => new Map(groups.flatMap((g) => g.categories.map((c) => [c.id, c.name]))), [groups]);
  const list = rules.data?.rules ?? [];
  const needle = search.trim().toLowerCase();
  const shown = needle
    ? list.filter((r) =>
        [r.pattern, r.payee ?? "", r.categoryId ? (categoryName.get(r.categoryId) ?? "") : ""].some((t) =>
          t.toLowerCase().includes(needle),
        ),
      )
    : list;

  const form = (rule: Rule | null) => (close: () => void) => (
    <RuleForm
      rule={rule}
      groups={groups}
      sharing={sharing}
      onSave={(body) => (rule ? writes.update.run({ ...body, ruleId: rule.id }) : writes.create.run(body))}
      onRemove={rule ? () => writes.remove.run(rule.id) : undefined}
      close={close}
    />
  );

  return (
    <div className="flex flex-col gap-4">
      <SettingsHeader
        title="Payee rules"
        about="Rules fill in new bank transactions. You still approve each one."
        action={
          <>
            <Button
              size="small"
              isDisabled={writes.fromHistory.pending}
              onPress={() => void writes.fromHistory.run(null).catch(() => {})}
            >
              Make rules from history
            </Button>
            <Button size="small" variant="primary" isDisabled={adding} onPress={() => setAdding(true)}>
              Add a rule
            </Button>
          </>
        }
      />

      {rules.isPending ? (
        <Panel aria-busy="true" className="h-[320px]" />
      ) : rules.isError ? (
        <Panel>
          <p className="text-negative">{rules.error.message}</p>
        </Panel>
      ) : list.length === 0 && !adding ? (
        <Panel>
          <h2 className="font-display text-subtitle font-bold">No rules yet</h2>
          <p className="mt-2 max-w-[60ch] text-slate">
            Allot can make rules from your past transactions, using each payee's most common category.
          </p>
        </Panel>
      ) : (
        <Panel aria-label="Rules" className="pt-2 pb-1">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-subtitle font-bold">{plural(list.length, "rule", "rules")}</h2>
            <TextField aria-label="Search the rules" value={search} onChange={setSearch} className="w-full sm:w-72">
              <Input placeholder="Search" autoComplete="off" className={cx(inputClass, "h-9")} />
            </TextField>
          </div>
          <div
            aria-hidden="true"
            className={cx("hidden h-8 items-center border-b border-rule pr-6 text-small text-slate", ruleColumns)}
          >
            <span>When the bank text</span>
            <span>Payee</span>
            <span>Category</span>
          </div>
          <ul>
            {adding && (
              <OpenRow
                key="new"
                label="Add a rule"
                display={null}
                open
                onClose={() => setAdding(false)}
                edit={form(null)}
              />
            )}
            {shown.map((r) => (
              <OpenRow
                key={r.id}
                cue={null}
                label={`Change the rule for "${r.pattern}"`}
                className={cx("flex flex-col gap-0.5", ruleColumns, "sm:items-center")}
                edit={form(r)}
                display={
                  <>
                    <span className="min-w-0 truncate">
                      <span className="text-slate">{matchWords[r.match]} </span>
                      <span className="font-semibold">"{r.pattern}"</span>
                    </span>
                    <span className="truncate text-small text-slate sm:text-body sm:text-ink">
                      {r.payee ?? <span className="text-slate">From the bank text</span>}
                    </span>
                    <span className="min-w-0 break-words text-small text-slate sm:text-body sm:text-ink">
                      {r.categoryId ? (
                        (categoryName.get(r.categoryId) ?? "A deleted category")
                      ) : (
                        <span className="text-slate">No category</span>
                      )}
                      {r.shared && (
                        <span className="ml-2 inline-block rounded-control border-[1.5px] border-wheat whitespace-nowrap px-1.5 text-small font-semibold">
                          Shared{r.shareBps !== null ? ` ${r.shareBps / 100}%` : ""}
                        </span>
                      )}
                    </span>
                  </>
                }
              />
            ))}
          </ul>
          {shown.length === 0 && !adding && <p className="py-3 text-slate">No rules match "{search.trim()}".</p>}
        </Panel>
      )}
    </div>
  );
}

/** The columns, from `sm`: what the rule looks for, the payee name it gives, and the category. */
const ruleColumns = "sm:grid sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] sm:gap-x-3";

const matchOptions: { id: RuleMatch; name: string }[] = [
  { id: "contains", name: "Contains" },
  { id: "starts_with", name: "Starts with" },
  { id: "exact", name: "Is exactly" },
];

function RuleForm({
  rule,
  groups,
  sharing,
  onSave,
  onRemove,
  close,
}: {
  rule: Rule | null;
  groups: CategoryGroup[];
  /** Whether the plan shares expenses, so a rule can mark what it matches as shared. */
  sharing: boolean;
  onSave: (body: RuleBody) => Promise<unknown>;
  onRemove: (() => Promise<unknown>) | undefined;
  close: () => void;
}) {
  const initial = {
    match: rule?.match ?? "contains",
    pattern: rule?.pattern ?? "",
    payee: rule?.payee ?? "",
    categoryId: rule?.categoryId ?? null,
    shared: rule?.shared ?? false,
    share: rule?.shareBps != null ? String(rule.shareBps / 100) : "",
  };
  const [match, setMatch] = useState<RuleMatch>(initial.match);
  const [pattern, setPattern] = useState(initial.pattern);
  const [payee, setPayee] = useState(initial.payee);
  const [categoryId, setCategoryId] = useState<string | null>(initial.categoryId);
  const [shared, setShared] = useState(initial.shared);
  const [share, setShare] = useState(initial.share);
  const [removing, setRemoving] = useState(false);
  const changed =
    match !== initial.match ||
    pattern !== initial.pattern ||
    payee !== initial.payee ||
    categoryId !== initial.categoryId ||
    shared !== initial.shared ||
    share !== initial.share;

  async function save() {
    if (!pattern.trim()) return "Type the bank text the rule looks for.";
    if (!payee.trim() && !categoryId && !shared) return "Choose a payee name, a category, shared, or more than one.";
    const percent = share.trim().replace(/%$/, "");
    const shareBps = shared && percent !== "" ? Math.round(Number(percent) * 100) : null;
    if (
      shareBps !== null &&
      !(Number.isFinite(shareBps) && shareBps >= 0 && shareBps <= 10_000 && Number(percent) * 100 === shareBps)
    ) {
      return "The share is a percentage from 0 to 100, with at most two decimals, or empty for the usual split.";
    }
    await onSave({ match, pattern, payee: payee.trim() || null, categoryId, shared, shareBps });
  }

  async function remove() {
    if (!onRemove) return;
    setRemoving(true);
    try {
      await onRemove();
      close();
    } catch {
      // The write says what went wrong in a toast.
      setRemoving(false);
    }
  }

  return (
    <RowForm
      title={rule ? `the rule for "${rule.pattern}"` : "a new rule"}
      wide
      changed={changed}
      action={rule ? "Save" : "Add"}
      onSave={save}
      close={close}
      extra={
        onRemove && (
          <Button variant="quiet" size="small" isDisabled={removing} onPress={() => void remove()}>
            Remove
          </Button>
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
        <Select
          selectedKey={match}
          onSelectionChange={(key) => setMatch(key as RuleMatch)}
          className="flex flex-col gap-1"
        >
          <Label className={labelClass}>When the bank text</Label>
          <AriaButton
            className={cx(
              inputClass,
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
            className="w-(--trigger-width) rounded-control bg-chalk p-1 text-ink shadow-pop outline-none"
          >
            <ListBox items={matchOptions} className="outline-none">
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
        <TextField value={pattern} onChange={setPattern} autoFocus className="flex flex-col gap-1">
          <Label className={labelClass}>Text</Label>
          <Input autoComplete="off" maxLength={100} placeholder="tim hortons" className={inputClass} />
        </TextField>
      </div>
      <p className="-mt-2 text-small text-slate">Capitals don't matter. Payee names are checked too.</p>
      <TextField value={payee} onChange={setPayee} className="flex flex-col gap-1">
        <Label className={labelClass}>Payee name (optional)</Label>
        <Input autoComplete="off" maxLength={200} placeholder="From the bank text" className={inputClass} />
      </TextField>
      <div className="flex items-end gap-2">
        <CategoryPicker
          label="Category (optional)"
          groups={groups}
          value={categoryId}
          onChange={setCategoryId}
          className="flex-1"
        />
        {categoryId && (
          <Button variant="quiet" onPress={() => setCategoryId(null)}>
            Clear
          </Button>
        )}
      </div>
      {(sharing || shared) && (
        <div className="flex flex-col gap-2">
          <Checkbox
            isSelected={shared}
            onChange={setShared}
            description="Matching transactions wait on the Settle up screen to be added to a tab."
          >
            Mark as shared
          </Checkbox>
          {shared && (
            <TextField value={share} onChange={setShare} className="ml-7 flex max-w-[260px] flex-col gap-1">
              <Label className={labelClass}>This plan's share (%)</Label>
              <Input inputMode="decimal" autoComplete="off" placeholder="The usual split" className={inputClass} />
            </TextField>
          )}
        </div>
      )}
    </RowForm>
  );
}
