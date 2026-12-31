/**
 * What the screens of Settings are built from, laid out like the rest of the app: a header that stays at
 * the top, as an account's does, and one row for each setting with what it's set to. A row opens in place to
 * change it, as a register's row does, and saves on its own.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Choice, ChoiceSelect } from "../ui/ChoiceSelect";
import { OpenRow } from "../ui/OpenRow";
import { RowForm } from "../ui/RowForm";
import { SettingsHeader } from "../ui/SettingsHeader";
import { cx } from "../ui/cx";
import { LoadingPanel } from "../ui/LoadingPanel";
import { Panel } from "../ui/Panel";
import { SECTION_TITLES, type SectionId } from "./sections";

/** One page of Settings: its header, then what's in it. Narrow, so what each setting is set to stays near its name. */
export function Section({
  id,
  about,
  action,
  children,
}: {
  id: SectionId;
  about?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex w-full max-w-[640px] flex-col gap-4">
      <SettingsHeader title={SECTION_TITLES[id]} about={about} action={action} />
      {children}
    </div>
  );
}

/** A part of a page with a name of its own. An address ending in #`id` opens the page there. */
export function Part({
  id,
  title,
  about,
  action,
  children,
}: {
  id: string;
  title: string;
  about?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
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
  if (busy) return <LoadingPanel className="min-h-[140px]" />;
  return (
    <Panel className="pt-1 pb-1">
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
          <span
            className={cx(
              "min-w-0 break-words sm:ml-auto sm:text-right",
              todo ? "font-semibold text-negative" : edit ? "text-ink" : "text-slate",
            )}
          >
            {value}
          </span>
        </>
      }
    />
  );
}

/** A row's form with one choice from a list. */
export function ChoiceForm({
  title,
  initial,
  options,
  description,
  action,
  onSave,
  close,
}: {
  title: string;
  initial: string;
  options: Choice[];
  description?: string;
  action?: string;
  onSave: (id: string) => Promise<void>;
  close: () => void;
}) {
  const [id, setId] = useState(initial);
  return (
    <RowForm title={title} changed={id !== initial} action={action} onSave={() => onSave(id)} close={close}>
      <ChoiceSelect label={title} value={id} onChange={setId} options={options} description={description} />
    </RowForm>
  );
}
