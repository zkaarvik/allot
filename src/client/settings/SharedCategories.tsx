/**
 * Shared categories (product plan §6.3, technical design §11): the short list both plans count shared
 * spending in. One row for each, laid out like the register's, with this plan's categories in it and the one
 * settling up goes to; a row opens in place to change them and saves on its own. Name matching fills in what
 * it can in one go. Renaming or removing one changes it for both plans.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { plainCategoryName } from "../../domain/categoryMatch";
import { plural } from "../../domain/words";
import { api, call } from "../lib/api";
import { errorMessage } from "../lib/errorMessage";
import { planKeys } from "../lib/plan";
import { categoriesQuery } from "../lib/register";
import { sharingQuery } from "../lib/sharing";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { ChoiceSelect } from "../ui/ChoiceSelect";
import { AppDialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { OpenRow } from "../ui/OpenRow";
import { Problem } from "../ui/Problem";
import { RowForm } from "../ui/RowForm";
import { cx } from "../ui/cx";
import { Panel } from "../ui/Panel";
import { labelClass } from "../ui/fieldStyles";
import {
  changes,
  type Mappings,
  matchStarting,
  ownIn,
  savedMappings,
  settleTarget,
  startingCategories,
  suggest,
} from "./categoryMappings";
import { Part, Rows } from "./forms";

const NONE = "none";
const ABOUT =
  "Choose which of this plan's categories count in each shared category, and which one gets the money when you settle up.";

type Own = { id: string; name: string; group: string };
type Shared = { id: string; name: string };

export function SharedCategories({ planId }: { planId: string }) {
  const sharing = useQuery(sharingQuery);
  const categories = useQuery(categoriesQuery(planId));
  const own = useMemo<Own[]>(
    () =>
      (categories.data?.groups ?? [])
        .filter((g) => !g.system)
        .flatMap((g) =>
          g.categories.filter((c) => c.role === "spending").map((c) => ({ id: c.id, name: c.name, group: g.name })),
        ),
    [categories.data],
  );
  const saved = useMemo(() => savedMappings(sharing.data?.mappings ?? [], planId, own), [sharing.data, planId, own]);

  if (!sharing.data || !categories.data) {
    const error = sharing.error ?? categories.error;
    return (
      <Part id="shared-categories" title="Shared categories" about={ABOUT}>
        <Rows busy={!error}>
          <Problem message={error?.message ?? null} />
        </Rows>
      </Part>
    );
  }
  return (
    <Mapper planId={planId} own={own} shared={sharing.data.sharedCategories.filter((c) => !c.archived)} saved={saved} />
  );
}

/** Whether a shared category has only this plan's category of the same name in it, which settling up goes to too: nothing to look over. */
function sameHere(category: Shared, own: Own[], saved: Mappings): boolean {
  const inIt = ownIn(saved, category.id, own);
  const only = inIt.length === 1 ? inIt[0] : undefined;
  const plain = (name: string) => plainCategoryName(name).toLowerCase();
  return (
    only !== undefined &&
    plain(only.name) === plain(category.name) &&
    settleTarget(saved, category.id, own)?.id === only.id
  );
}

/** The columns, from `sm`: the shared category, this plan's categories in it, and where settling up goes. */
const columns = "sm:grid sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)_minmax(0,1fr)] sm:gap-x-3";

function Mapper({ planId, own, shared, saved }: { planId: string; own: Own[]; shared: Shared[]; saved: Mappings }) {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toMatch = changes(saved, suggest(saved, own, shared));
  const matchCount = toMatch.import.length + toMatch.settlement.length;
  const allSame = shared.every((c) => sameHere(c, own, saved));
  const notShared = own.filter((c) => !saved.counts[c.id]);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: sharingQuery.queryKey });
    // What's owed to each category on the plan follows these.
    await queryClient.invalidateQueries({ queryKey: planKeys.all(planId) });
  }

  async function saveMappings(json: ReturnType<typeof changes>) {
    await call(api.sharing.plans[":planId"].mappings.$put({ param: { planId }, json }));
    await refresh();
  }

  async function add(names: string[]) {
    const { sharedCategories } = await call(api.sharing.categories.$post({ json: { names } }));
    await queryClient.invalidateQueries({ queryKey: sharingQuery.queryKey });
    return sharedCategories;
  }

  async function update(sharedCategoryId: string, json: { name: string } | { archived: true }) {
    await call(api.sharing.categories[":sharedCategoryId"].$patch({ param: { sharedCategoryId }, json }));
    await queryClient.invalidateQueries({ queryKey: sharingQuery.queryKey });
    // Its name is on the plan and in Settle up, in both plans.
    await queryClient.invalidateQueries({ queryKey: ["plan"] });
  }

  async function run(work: () => Promise<string>) {
    setProblem(null);
    setBusy(true);
    try {
      showToast({ message: await work() });
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  /** Shared categories from the ones couples usually split, when there are none yet, matched to where they came from. */
  const startFromPlan = () =>
    run(async () => {
      const starting = startingCategories(own);
      if (starting.length === 0)
        throw new Error("No categories in this plan look shared. Add shared categories by name.");
      const made = await add(starting.map((c) => c.name));
      await saveMappings({ import: matchStarting(starting, made), settlement: [] });
      return `Added and matched ${plural(made.length, "shared category", "shared categories")}.`;
    });

  const matchByName = () =>
    run(async () => {
      await saveMappings(toMatch);
      return `Matched ${matchCount} by name. Check each row.`;
    });

  return (
    <Part
      id="shared-categories"
      title="Shared categories"
      about={ABOUT}
      action={
        matchCount > 0 && (
          <Button saves size="small" variant="primary" isDisabled={busy} onPress={() => void matchByName()}>
            Match by name
          </Button>
        )
      }
    >
      <Problem message={problem} />
      {shared.length === 0 ? (
        <Panel className="flex flex-col items-start gap-3">
          <p className="text-slate">
            No shared categories yet. Start from the ones couples usually split, such as rent and groceries, or add your
            own.
          </p>
          <Button saves variant="primary" isDisabled={busy} onPress={() => void startFromPlan()}>
            Start from this plan's categories
          </Button>
        </Panel>
      ) : (
        <Panel className="pt-1 pb-1">
          {!allSame && (
            <div
              aria-hidden="true"
              className={cx("hidden h-8 items-center border-b border-rule pr-16 text-small text-slate", columns)}
            >
              <span>Shared category</span>
              <span>Categories in this plan</span>
              <span>Category for settlements</span>
            </div>
          )}
          <ul>
            {shared.map((category) => (
              <SharedRow
                key={category.id}
                category={category}
                own={own}
                shared={shared}
                saved={saved}
                onSave={saveMappings}
                onUpdate={update}
              />
            ))}
          </ul>
          {notShared.length > 0 && (
            <p className="border-t border-rule py-3 text-small text-slate">
              <span className="font-semibold">Not shared:</span> {notShared.map((c) => c.name).join(", ")}
            </p>
          )}
        </Panel>
      )}
      <Rows>
        <OpenRow
          label="Add a shared category"
          cue="Add"
          display={<span className="font-semibold">Add a shared category</span>}
          edit={(close) => (
            <AddForm
              onAdd={async (name) => {
                await add([name]);
                showToast({ message: `Added ${name}.` });
              }}
              close={close}
            />
          )}
        />
      </Rows>
    </Part>
  );
}

function SharedRow({
  category,
  own,
  shared,
  saved,
  onSave,
  onUpdate,
}: {
  category: Shared;
  own: Own[];
  shared: Shared[];
  saved: Mappings;
  onSave: (json: ReturnType<typeof changes>) => Promise<void>;
  onUpdate: (sharedCategoryId: string, json: { name: string } | { archived: true }) => Promise<void>;
}) {
  const inIt = ownIn(saved, category.id, own);
  const target = settleTarget(saved, category.id, own);
  const same = sameHere(category, own, saved);
  return (
    <OpenRow
      label={`Change ${category.name}`}
      className={cx("flex flex-col items-start gap-0.5", columns, "sm:items-center")}
      cue={target ? "Change" : "Choose"}
      display={
        same ? (
          <>
            <span className="font-semibold break-words">{category.name}</span>
            <span className="text-small text-slate sm:col-span-2">Same in this plan</span>
          </>
        ) : (
          <>
            <span className="font-semibold break-words">{category.name}</span>
            <span className={cx("min-w-0 break-words", inIt.length === 0 && "text-slate")}>
              <span className={cx(labelClass, "sm:hidden")}>In this plan: </span>
              {inIt.length === 0 ? "None" : inIt.map((c) => c.name).join(", ")}
            </span>
            <span className={cx("min-w-0 break-words", !target && "font-semibold text-negative")}>
              <span className={cx(labelClass, "sm:hidden")}>Category for settlements: </span>
              {target ? target.name : "Choose one"}
            </span>
          </>
        )
      }
      edit={(close) => (
        <CategoryForm
          category={category}
          own={own}
          shared={shared}
          saved={saved}
          onSave={onSave}
          onUpdate={onUpdate}
          close={close}
        />
      )}
    />
  );
}

/** Renames or removes a shared category, ticks this plan's categories that count in it, and chooses where settling up goes. A category counts in one, so ticking it here takes it out of another. */
function CategoryForm({
  category,
  own,
  shared,
  saved,
  onSave,
  onUpdate,
  close,
}: {
  category: Shared;
  own: Own[];
  shared: Shared[];
  saved: Mappings;
  onSave: (json: ReturnType<typeof changes>) => Promise<void>;
  onUpdate: (sharedCategoryId: string, json: { name: string } | { archived: true }) => Promise<void>;
  close: () => void;
}) {
  const [now, setNow] = useState<Mappings>(saved);
  const [name, setName] = useState(category.name);
  const [removing, setRemoving] = useState(false);
  const toSave = changes(saved, now);
  const mapped = toSave.import.length + toSave.settlement.length > 0;
  const newName = name.trim();
  const inIt = ownIn(now, category.id, own);
  const only = inIt.length === 1 ? inIt[0] : undefined;
  const elsewhere = (c: Own) =>
    now.counts[c.id] && now.counts[c.id] !== category.id
      ? shared.find((s) => s.id === now.counts[c.id])?.name
      : undefined;
  return (
    <RowForm
      title={category.name}
      wide
      changed={mapped || newName !== category.name}
      onSave={async () => {
        if (!newName) return `Type a name, or cancel to keep ${category.name}.`;
        if (newName !== category.name) await onUpdate(category.id, { name: newName });
        if (mapped) await onSave(toSave);
        showToast({ message: `Saved ${newName}.` });
      }}
      close={close}
      extra={
        <Button saves size="small" onPress={() => setRemoving(true)}>
          Remove
        </Button>
      }
    >
      <div className="max-w-[360px]">
        <Field label="Shared category" value={name} onChange={setName} />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={cx(labelClass, "mb-1.5")}>Categories in this plan</legend>
        <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
          {own.map((c) => (
            <Checkbox
              key={c.id}
              isSelected={now.counts[c.id] === category.id}
              onChange={(on) => setNow((m) => ({ ...m, counts: { ...m.counts, [c.id]: on ? category.id : null } }))}
            >
              {c.name}
              {elsewhere(c) && <span className="ml-1.5 text-small text-slate">now in {elsewhere(c)}</span>}
            </Checkbox>
          ))}
        </div>
      </fieldset>
      <ChoiceSelect
        label="Category for settlements"
        value={now.settles[category.id] ?? NONE}
        onChange={(id) => setNow((m) => ({ ...m, settles: { ...m.settles, [category.id]: id === NONE ? null : id } }))}
        options={[
          { id: NONE, name: only ? `${only.name}, the only one in it` : "Not chosen yet" },
          ...own.map((c) => ({ id: c.id, name: `${c.name} (${c.group})` })),
        ]}
        description={settleTarget(now, category.id, own) ? undefined : "Choose one before settling up."}
        className="max-w-[360px]"
      />
      <AppDialog isOpen={removing} onClose={() => setRemoving(false)} title={`Remove ${category.name}?`}>
        <RemoveForm
          category={category}
          onRemove={() => onUpdate(category.id, { archived: true })}
          onClose={() => setRemoving(false)}
        />
      </AppDialog>
    </RowForm>
  );
}

/** Asks before a shared category is removed, and says why when it can't be. */
function RemoveForm({
  category,
  onRemove,
  onClose,
}: {
  category: Shared;
  onRemove: () => Promise<void>;
  onClose: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function remove() {
    setProblem(null);
    setBusy(true);
    try {
      await onRemove();
      showToast({ message: `Removed ${category.name}.` });
    } catch (error) {
      setProblem(errorMessage(error));
      setBusy(false);
    }
  }
  return (
    <>
      <p>
        No category in either plan will count in {category.name} any more. Past settlements keep {category.name}.
      </p>
      <Problem message={problem} />
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button saves variant="primary" isDisabled={busy} onPress={() => void remove()}>
          Remove
        </Button>
      </div>
    </>
  );
}

function AddForm({ onAdd, close }: { onAdd: (name: string) => Promise<void>; close: () => void }) {
  const [name, setName] = useState("");
  return (
    <RowForm
      title="Add a shared category"
      action="Add"
      changed={name.trim() !== ""}
      onSave={async () => (name.trim() ? onAdd(name.trim()) : "Type a name, such as Groceries.")}
      close={close}
    >
      <Field label="Shared category" value={name} onChange={setName} placeholder="Groceries" />
    </RowForm>
  );
}
