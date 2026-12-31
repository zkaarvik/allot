/** Naming your own groups and categories for a new plan, all in one place and added together. */
import { type FormEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button as AriaButton } from "react-aria-components";
import { NAME_MAX } from "../../domain/limits";
import { plural } from "../../domain/words";
import { errorMessage } from "../lib/errorMessage";
import { useCategoryWrites } from "../lib/manage";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { inputClass } from "../ui/fieldStyles";
import { Cross } from "../ui/icons";
import { LimitReached } from "../ui/LimitReached";
import { Problem } from "../ui/Problem";
import { sheetFooter } from "../ui/Surface";
import { MAX_GROUPS, namedGroups, NEW_GROUP, type OwnGroup, repeatedName, withBlank } from "./ownGroups";

interface OwnCategoriesProps {
  planId: string;
  /** Kept by whoever opens the dialog, so closing it by accident doesn't lose what was typed. */
  groups: OwnGroup[];
  onChange: (groups: OwnGroup[]) => void;
  onAdded: () => void;
  onClose: () => void;
}

/** Which field: a group's name, or one of its categories. */
const place = (at: number, index?: number) => (index === undefined ? `${at}` : `${at}/${index}`);

export function OwnCategories({ planId, groups, onChange, onAdded, onClose }: OwnCategoriesProps) {
  const writes = useCategoryWrites(planId);
  const form = useRef<HTMLFormElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The field to fix before adding, and what's wrong with it. */
  const [wrong, setWrong] = useState<{ place: string; message: string } | null>(null);
  const wrongId = useId();
  const limitId = useId();
  const count = namedGroups(groups).reduce((n, g) => n + g.categories.length, 0);

  const focus = (to: string) => form.current?.querySelector<HTMLElement>(`[data-place="${to}"]`)?.focus();
  const change = (next: OwnGroup[]) => {
    setWrong(null);
    onChange(next);
  };
  /** Changes the list, then moves the focus to a field that may be new. */
  const changeAndFocus = (next: OwnGroup[], to: string) => {
    flushSync(() => change(next));
    focus(to);
  };
  const withGroup = (at: number, to: Partial<OwnGroup>) => groups.map((g, i) => (i === at ? { ...g, ...to } : g));

  /** Enter goes to the next field, so a list can be typed without the mouse. Only the button adds it all. */
  const onEnter = (event: KeyboardEvent, to: string) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    focus(to);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (writes.addMany.pending) return;
    setProblem(null);
    for (const [at, group] of groups.entries()) {
      const name = group.name.trim();
      const empty = group.categories.every((c) => !c.trim());
      const found =
        !name && !empty
          ? { place: place(at), message: "Give this group a name." }
          : // One that's already in the plan can stay empty.
            name && empty && !group.id
            ? { place: place(at, 0), message: `Add a category to ${name}, or remove the group.` }
            : null;
      if (found) {
        flushSync(() => setWrong(found));
        return focus(found.place);
      }
    }
    const repeated = repeatedName(groups);
    if (repeated) {
      const here = place(repeated.at, repeated.index);
      const message =
        repeated.index === undefined
          ? `Another group is called ${repeated.name}. Choose a different name.`
          : `Another category in this group is called ${repeated.name}. Choose a different name.`;
      flushSync(() => setWrong({ place: here, message }));
      return focus(here);
    }
    try {
      await writes.addMany.run(namedGroups(groups));
      onAdded();
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }

  const limitAt = (here: string) => `${limitId}-${here}`;
  const field = (here: string, value: string) => ({
    "data-place": here,
    "data-invalid": wrong?.place === here || undefined,
    "aria-invalid": wrong?.place === here || undefined,
    "aria-describedby":
      [wrong?.place === here && wrongId, value.length >= NAME_MAX && limitAt(here)].filter(Boolean).join(" ") ||
      undefined,
    value,
    maxLength: NAME_MAX,
    autoComplete: "off",
  });
  const problemAt = (here: string) =>
    wrong?.place === here && (
      <div id={wrongId}>
        <Problem message={wrong.message} />
      </div>
    );

  return (
    <form ref={form} onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <p className="text-slate">Categories go in groups, such as Rent and Phone in a group named Bills.</p>
      <ul className="flex flex-col gap-3">
        {groups.map((group, at) => {
          const called = group.name.trim() || `group ${at + 1}`;
          return (
            <li key={at}>
              <fieldset className="flex min-w-0 flex-col gap-2 rounded-control bg-nav p-3">
                <legend className="sr-only">{group.name.trim() || `Group ${at + 1}`}</legend>
                <div className="flex items-center gap-1">
                  <input
                    {...field(place(at), group.name)}
                    // The first thing to type: the name, or a category for a group that has one.
                    autoFocus={at === 0 && !group.name}
                    aria-label={`Name for group ${at + 1}`}
                    placeholder="Group name"
                    onChange={(event) => change(withGroup(at, { name: event.target.value }))}
                    onKeyDown={(event) => onEnter(event, place(at, 0))}
                    className={cx(inputClass, "font-bold")}
                  />
                  {!group.id && groups.length > 1 && (
                    <Remove
                      label={`Remove ${called}`}
                      onPress={() =>
                        changeAndFocus(
                          groups.filter((_, i) => i !== at),
                          place(Math.min(at, groups.length - 2)),
                        )
                      }
                    />
                  )}
                </div>
                <LimitReached value={group.name} id={limitAt(place(at))} />
                {problemAt(place(at))}
                <ul
                  aria-label={`Categories in ${called}`}
                  className="ml-2 flex flex-col gap-1.5 border-l-2 border-edge pl-3"
                >
                  {group.categories.map((category, index) => {
                    const last = index === group.categories.length - 1;
                    return (
                      <li key={index} className="flex flex-col gap-1">
                        <div className="flex items-center gap-1">
                          <input
                            {...field(place(at, index), category)}
                            autoFocus={at === 0 && index === 0 && group.name !== ""}
                            aria-label={`Category ${index + 1} in ${called}`}
                            placeholder={index === 0 ? "Category name" : last ? "Another category" : "Category name"}
                            onChange={(event) =>
                              change(
                                withGroup(at, {
                                  categories: withBlank(group.categories.with(index, event.target.value)),
                                }),
                              )
                            }
                            onKeyDown={(event) => onEnter(event, place(at, index + 1))}
                            className={inputClass}
                          />
                          {/* The blank one at the end is where the next goes, so its place is kept but there's nothing to remove. */}
                          {last && !category ? (
                            <span className="w-10 flex-none sm:w-8" />
                          ) : (
                            <Remove
                              label={`Remove ${category.trim() || `category ${index + 1}`}`}
                              onPress={() =>
                                changeAndFocus(
                                  withGroup(at, {
                                    categories: withBlank(group.categories.filter((_, i) => i !== index)),
                                  }),
                                  place(at, index),
                                )
                              }
                            />
                          )}
                        </div>
                        <LimitReached value={category} id={limitAt(place(at, index))} />
                        {problemAt(place(at, index))}
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
            </li>
          );
        })}
      </ul>
      {groups.length < MAX_GROUPS && (
        <Button
          size="small"
          className="self-start"
          onPress={() => changeAndFocus([...groups, NEW_GROUP], place(groups.length))}
        >
          Add another group
        </Button>
      )}
      <Problem message={problem} />
      <div className={cx("flex flex-wrap justify-end gap-2", sheetFooter)}>
        <Button onPress={onClose}>Cancel</Button>
        <Button saves type="submit" variant="primary" isDisabled={count === 0 || writes.addMany.pending}>
          {count === 0 ? "Add categories" : `Add ${plural(count, "category", "categories")}`}
        </Button>
      </div>
    </form>
  );
}

function Remove({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <AriaButton
      aria-label={label}
      onPress={onPress}
      className="grid h-11 w-10 flex-none place-items-center rounded-tab text-slate outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus data-hovered:text-ink sm:h-8 sm:w-8"
    >
      <Cross className="size-3.5" />
    </AriaButton>
  );
}
