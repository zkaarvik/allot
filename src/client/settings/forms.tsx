/**
 * What the screens of Settings are built from, laid out like the rest of the app: a header that stays at
 * the top, as an account's does, and one row for each setting with what it's set to. A row opens in place to
 * change it, as a register's row does, and saves on its own.
 */
import { useBlocker } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { inputClass, labelClass } from "../accounts/fields";
import { Button } from "../ui/Button";
import { type Choice, ChoiceSelect } from "../ui/ChoiceSelect";
import { cx } from "../ui/cx";
import { AppDialog } from "../ui/Dialog";
import { Panel, rowRule } from "../ui/Panel";
import { headingClass, StickyHeader } from "../ui/StickyHeader";
import { SECTION_TITLES, type SectionId } from "./sections";

export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Problem({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="text-negative">
      {message}
    </p>
  ) : null;
}

/** A screen's name and its main action, in one row that stays at the top; `about` is a line under it that scrolls away. */
export function SettingsHeader({ title, about, action }: { title: string; about?: ReactNode; action?: ReactNode }) {
  return (
    <StickyHeader label={title} line={about && <div className="max-w-[76ch] basis-full">{about}</div>}>
      {/* In a box of its own it's never narrower than its longest word: on a phone, the buttons wrap instead. */}
      <div>
        <h1 className={headingClass}>{title}</h1>
      </div>
      {action && <div className="flex flex-wrap justify-end gap-2">{action}</div>}
    </StickyHeader>
  );
}

/** One page of Settings: its header, then what's in it. Narrow, so what each setting is set to stays near its name. */
export function Section({ id, about, action, children }: { id: SectionId; about?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex w-full max-w-[640px] flex-col gap-4">
      <SettingsHeader title={SECTION_TITLES[id]} about={about} action={action} />
      {children}
    </div>
  );
}

/** A part of a page with a name of its own. An address ending in #`id` opens the page there. */
export function Part({ id, title, about, action, children }: { id: string; title: string; about?: string; action?: ReactNode; children: ReactNode }) {
  const part = useRef<HTMLElement>(null);
  // Once it has its content: what's above it has loaded by then too.
  useEffect(() => {
    if (window.location.hash === `#${id}`) part.current?.scrollIntoView();
  }, [id]);
  return (
    <section ref={part} id={id} aria-labelledby={`${id}-title`} className="mt-2 flex scroll-mt-16 flex-col gap-2">
      <div className="flex items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 id={`${id}-title`} className="font-display text-title font-bold">
            {title}
          </h2>
          {about && <p className="text-small text-slate">{about}</p>}
        </div>
        {action && <div className="flex-none">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** The panel a section's rows sit in. */
export function Rows({ children, busy }: { children?: ReactNode; busy?: boolean }) {
  return (
    <Panel aria-busy={busy || undefined} className={cx("pt-1 pb-1", busy && "min-h-[140px]")}>
      <ul>{children}</ul>
    </Panel>
  );
}

interface SettingRowProps {
  label: string;
  /** What it's set to now. */
  value: ReactNode;
  /** Marks a value that still has to be chosen. */
  todo?: boolean;
  /** A line under the row, such as why it can't change. */
  note?: ReactNode;
  /** The form that changes it, given a way to close; left out for a setting that can't change here. */
  edit?: (close: () => void) => ReactNode;
}

/**
 * A row that opens in place, as a register's row does: `display` is what it shows closed, and `edit` the form
 * that takes its place, given a way to close. Without `edit` it's only shown. Focus comes back to the row once
 * its form closes.
 */
export function OpenRow({
  label,
  display,
  note,
  edit,
  open: openFromOutside = false,
  onClose,
  className,
  cue = "Change",
}: {
  /** What pressing it does, for screen readers: "Change the rule for costco". */
  label: string;
  display: ReactNode;
  note?: ReactNode;
  edit?: ((close: () => void) => ReactNode) | undefined;
  /** Opens it from elsewhere, such as a button that adds one. */
  open?: boolean;
  onClose?: () => void;
  className?: string;
  /** The word at the end that says it can be changed; null for an arrow, in a long list where the word would repeat. */
  cue?: string | null;
}) {
  const [open, setOpen] = useState(openFromOutside);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const close = () => {
    setOpen(false);
    onClose?.();
  };

  return (
    <li className={cx("py-1", rowRule())}>
      {open && edit ? (
        <div className="py-2">{edit(close)}</div>
      ) : (
        <>
          {edit ? (
            <button
              ref={button}
              type="button"
              aria-label={label}
              aria-expanded={false}
              onClick={() => setOpen(true)}
              className="group/row -mx-2.5 flex min-h-11 sm:min-h-9 w-[calc(100%+1.25rem)] cursor-default items-center gap-2 rounded-tab px-2.5 py-1.5 text-left outline-none hover:bg-raised focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className={cx("min-w-0 flex-1", className)}>{display}</span>
              {cue === null ? (
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none text-slate">
                  <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <span className="w-14 flex-none text-right text-small font-semibold text-slate group-hover/row:text-ink">{cue}</span>
              )}
            </button>
          ) : (
            <div className="flex min-h-11 sm:min-h-9 items-center py-1.5 pr-16 sm:py-1">
              <span className={cx("min-w-0 flex-1", className)}>{display}</span>
            </div>
          )}
          {note && <p className="-mt-0.5 pb-1.5 text-small text-slate">{note}</p>}
        </>
      )}
    </li>
  );
}

/** A setting: its name, and what it's set to on the right. Pressing it opens the form that changes it in its place. */
export function SettingRow({ label, value, todo = false, note, edit }: SettingRowProps) {
  return (
    <OpenRow
      label={typeof value === "string" ? `${label}, ${value}` : label}
      note={note}
      edit={edit}
      cue={todo ? "Choose" : "Change"}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-0.5 sm:flex-nowrap"
      display={
        <>
          <span className="font-semibold">{label}</span>
          <span className={cx("min-w-0 break-words sm:ml-auto sm:text-right", todo ? "font-semibold text-negative" : edit ? "text-ink" : "text-slate")}>{value}</span>
        </>
      }
    />
  );
}

/**
 * The form inside an open row: its fields, then Cancel and the save button. Problems show in place; saving
 * closes it. While it has changes, leaving the screen asks first.
 */
export function RowForm({
  title,
  changed,
  action = "Save",
  onSave,
  close,
  extra,
  wide = false,
  children,
}: {
  title: string;
  changed: boolean;
  action?: string;
  /** Saves, or throws with what's wrong; a string it returns is a problem to show instead. */
  onSave: () => Promise<string | void>;
  close: () => void;
  /** Another action, at the start of the buttons: "Remove the rule". */
  extra?: ReactNode;
  /** For a form with more than a field or two. */
  wide?: boolean;
  children: ReactNode;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const heading = useId();
  const form = useRef<HTMLFormElement>(null);
  // Opening the row moves into its first field, unless one already asked for focus, so typing, Escape and Tab start from there.
  useEffect(() => {
    if (!form.current?.contains(document.activeElement)) form.current?.querySelector<HTMLElement>("input:not([type=hidden]), button")?.focus();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed) return close();
    setProblem(null);
    setSaving(true);
    try {
      const refused = await onSave();
      if (refused) setProblem(refused);
      else close();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      ref={form}
      aria-labelledby={heading}
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && close()}
      className={cx("flex flex-col gap-3", wide ? "max-w-[720px]" : "max-w-[480px]")}
    >
      <h2 id={heading} className="sr-only">
        Change {title}
      </h2>
      {children}
      <Problem message={problem} />
      <div className="flex flex-wrap justify-end gap-2">
        {extra && <div className="mr-auto">{extra}</div>}
        <Button size="small" onPress={close}>
          Cancel
        </Button>
        <Button saves size="small" type="submit" variant="primary" isDisabled={saving}>
          {action}
        </Button>
      </div>
      <UnsavedChanges changed={changed} />
    </form>
  );
}

/** A row's form with one choice from a list. */
export function ChoiceForm({ title, initial, options, description, action, onSave, close }: { title: string; initial: string; options: Choice[]; description?: string; action?: string; onSave: (id: string) => Promise<void>; close: () => void }) {
  const [id, setId] = useState(initial);
  return (
    <RowForm title={title} changed={id !== initial} action={action} onSave={() => onSave(id)} close={close}>
      <ChoiceSelect label={title} value={id} onChange={setId} options={options} description={description} />
    </RowForm>
  );
}

export function Field({
  label,
  value,
  onChange,
  placeholder,
  description,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: string;
  inputMode?: "decimal";
}) {
  return (
    <TextField value={value} onChange={onChange} className="flex flex-col gap-1">
      <Label className={labelClass}>{label}</Label>
      <Input autoComplete="off" maxLength={100} placeholder={placeholder} inputMode={inputMode} onFocus={(e) => e.currentTarget.select()} className={inputClass} />
      {description && <p className="text-small text-slate">{description}</p>}
    </TextField>
  );
}

/** Asks before leaving a screen whose changes aren't saved. */
export function UnsavedChanges({ changed }: { changed: boolean }) {
  const changedRef = useRef(changed);
  useEffect(() => {
    changedRef.current = changed;
  }, [changed]);
  const blocker = useBlocker({ shouldBlockFn: () => changedRef.current, enableBeforeUnload: () => changedRef.current, withResolver: true });
  return (
    <AppDialog isOpen={blocker.status === "blocked"} onClose={() => blocker.reset?.()} title="Leave without saving?">
      <p>Your changes will be lost.</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button onPress={() => blocker.proceed?.()}>Leave</Button>
        <Button variant="primary" onPress={() => blocker.reset?.()}>
          Keep editing
        </Button>
      </div>
    </AppDialog>
  );
}
