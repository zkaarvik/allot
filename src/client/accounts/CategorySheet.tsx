/**
 * Choosing a category on a phone: every category in its group with what's available this month, so one tap chooses,
 * without the keyboard. Typing in the search narrows them. In a form, choosing closes the sheet; for a transaction to
 * approve, the sheet stays open with buttons to save the category or approve with it. A wider screen has the picker in fields.tsx.
 */
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { Button as AriaButton } from "react-aria-components";
import { cents } from "../../domain/money";
import { monthQuery } from "../lib/plan";
import type { CategoryGroup } from "../lib/register";
import { useThisMonth } from "../lib/thisMonth";
import { cx } from "../ui/cx";
import { Money } from "../ui/Money";
import { rowRule } from "../ui/Panel";
import { sheetFooter, Surface, SurfaceTitle } from "../ui/Surface";
import { inputClass, labelClass } from "./fields";

interface CategorySheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  /** What it's for, such as the transaction's amount and date. */
  about?: ReactNode;
  groups: CategoryGroup[];
  value: string | null;
  onPick: (categoryId: string) => void;
  /** Buttons for what to do with the category chosen, when choosing one doesn't close the sheet. */
  actions?: ReactNode;
}

export function CategorySheet({ isOpen, onClose, title, about, actions, ...props }: CategorySheetProps) {
  return (
    <Surface open={{ is: isOpen, onClose }} tall>
      <SurfaceTitle>{title}</SurfaceTitle>
      {about && <p className="-mt-1 mb-2 text-small text-slate">{about}</p>}
      <Choices {...props} />
      {actions && <Chosen groups={props.groups} value={props.value} actions={actions} />}
    </Surface>
  );
}

/** What's chosen, which a search or scrolling can hide in the list, over the buttons that use it. */
function Chosen({ groups, value, actions }: Pick<CategorySheetProps, "groups" | "value" | "actions">) {
  const name = groups.flatMap((g) => g.categories).find((c) => c.id === value)?.name;
  return (
    <div className={cx("mt-auto", sheetFooter)}>
      <p role="status" className={cx("mb-2 truncate", name ? "font-semibold" : "text-slate")}>
        {name ?? "Choose a category"}
      </p>
      <div className="flex gap-2">{actions}</div>
    </div>
  );
}

function Choices({ groups, value, onPick }: Pick<CategorySheetProps, "groups" | "value" | "onPick">) {
  const { planId } = useParams({ strict: false });
  const month = useThisMonth();
  const view = useQuery({ ...monthQuery(planId ?? "", month), enabled: planId !== undefined }).data;
  const available = new Map(view?.groups.flatMap((g) => g.categories.map((c) => [c.id, c.available])));
  const [text, setText] = useState("");
  const typed = text.trim().toLowerCase();
  const headings = useId();
  const shown = groups
    .map((g) => ({ ...g, categories: g.categories.filter((c) => ((!c.hidden && !g.hidden) || c.id === value) && c.name.toLowerCase().includes(typed)) }))
    .filter((g) => g.categories.length > 0);
  const chooseFirst = (event: FormEvent) => {
    event.preventDefault();
    // Not the transaction's own form, which the sheet can be inside of.
    event.stopPropagation();
    const first = shown[0]?.categories[0];
    if (typed && first) onPick(first.id);
  };
  return (
    <>
      {/* Reaches over the sheet's padding, so rows don't show above it as they scroll. */}
      <form onSubmit={chooseFirst} className="sticky -top-3.5 z-10 -mx-5 bg-chalk px-5 pt-3.5 pb-2">
        <input type="search" enterKeyHint="done" autoComplete="off" aria-label="Search the categories" placeholder="Search categories" value={text} onChange={(e) => setText(e.target.value)} className={inputClass} />
      </form>
      {shown.length === 0 && <p className="py-3 text-slate">No category has that name.</p>}
      {shown.map((g) => (
        <section key={g.id} aria-labelledby={`${headings}-${g.id}`} className="pt-2">
          <h3 id={`${headings}-${g.id}`} className="font-display text-subtitle font-bold">
            {g.name}
          </h3>
          <ul>
            {g.categories.map((c) => {
              const left = available.get(c.id);
              return (
                <li key={c.id} className={rowRule()}>
                  <AriaButton
                    aria-current={c.id === value || undefined}
                    onPress={() => onPick(c.id)}
                    className={cx(
                      "-mx-2.5 flex min-h-12 w-[calc(100%+20px)] cursor-default items-center justify-between gap-3 rounded-tab px-2.5 text-left outline-none data-focus-visible:outline-2 data-focus-visible:outline-focus data-pressed:bg-nav",
                      c.id === value && "bg-nav font-semibold",
                    )}
                  >
                    <span className="min-w-0 leading-tight wrap-anywhere">{c.name}</span>
                    {left !== undefined && (
                      <span className="flex-none text-small">
                        <Money amount={cents(left)} tone="balance" className={cx(left >= 0 && "text-slate")} />
                        <span className="sr-only"> available</span>
                      </span>
                    )}
                  </AriaButton>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}

/** The field that opens the sheet, in a form. */
export function CategoryField({ label, hideLabel, groups, value, onChange, className }: { label: string; hideLabel?: boolean | undefined; groups: CategoryGroup[]; value: string | null; onChange: (categoryId: string) => void; className?: string | undefined }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const name = groups.flatMap((g) => g.categories).find((c) => c.id === value)?.name;
  return (
    <div className={cx("flex min-w-0 flex-col gap-1", className)}>
      <span id={`${id}-label`} className={hideLabel ? "sr-only" : labelClass}>
        {label}
      </span>
      <AriaButton
        aria-labelledby={`${id}-label ${id}-value`}
        onPress={() => setOpen(true)}
        className={cx(inputClass, "flex items-center justify-between gap-2 text-left data-focus-visible:border-ink")}
      >
        <span id={`${id}-value`} className={cx("truncate", !name && "text-slate")}>
          {name ?? "Choose a category"}
        </span>
        <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </AriaButton>
      <CategorySheet
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Choose a category"
        groups={groups}
        value={value}
        onPick={(categoryId) => {
          onChange(categoryId);
          setOpen(false);
        }}
      />
    </div>
  );
}
