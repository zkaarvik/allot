import { useBlocker } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "../lib/errorMessage";
import { useProblem } from "../lib/useProblem";
import { Button } from "./Button";
import { cx } from "./cx";
import { AppDialog } from "./Dialog";
import { Problem } from "./Problem";

/**
 * The form inside an open row: its fields, then Cancel and the save button. Problems show in place; saving
 * closes it. While it has changes, leaving the screen asks first.
 */
export function RowForm({
  title,
  changed,
  wrong = null,
  action = "Save",
  onSave,
  close,
  extra,
  wide = false,
  children,
}: {
  title: string;
  changed: boolean;
  /** What its fields have wrong as they are now, which saving shows instead. */
  wrong?: string | null;
  action?: string;
  /** Saves, or throws with what's wrong. */
  onSave: () => Promise<void>;
  close: () => void;
  /** Another action, at the start of the buttons: "Remove the rule". */
  extra?: ReactNode;
  /** For a form with more than a field or two. */
  wide?: boolean;
  children: ReactNode;
}) {
  const { problem, setProblem, needsFix } = useProblem(() => [wrong]);
  const [saving, setSaving] = useState(false);
  const heading = useId();
  const form = useRef<HTMLFormElement>(null);
  // Opening the row moves into its first field, unless one already asked for focus, so typing, Escape and Tab start from there.
  useEffect(() => {
    if (!form.current?.contains(document.activeElement))
      form.current?.querySelector<HTMLElement>("input:not([type=hidden]), button")?.focus();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed) return close();
    if (needsFix()) return;
    setProblem(null);
    setSaving(true);
    try {
      await onSave();
      close();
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

/** Asks before leaving a screen whose changes aren't saved. */
function UnsavedChanges({ changed }: { changed: boolean }) {
  const changedRef = useRef(changed);
  useEffect(() => {
    changedRef.current = changed;
  }, [changed]);
  const blocker = useBlocker({
    shouldBlockFn: () => changedRef.current,
    enableBeforeUnload: () => changedRef.current,
    withResolver: true,
  });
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
