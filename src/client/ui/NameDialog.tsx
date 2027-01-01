import { type FormEvent, useState } from "react";
import { errorMessage } from "../lib/errorMessage";
import { useProblem } from "../lib/useProblem";
import { Button } from "./Button";
import { AppDialog } from "./Dialog";
import { Field } from "./Field";
import { Problem } from "./Problem";

interface NameDialogProps {
  /** The current name, or one suggested for something new; null when the dialog is closed. */
  name: string | null;
  /** It names something new, so the name it starts with is saved too. */
  isNew?: boolean;
  title: string;
  label: string;
  /** The save button's label, such as "Rename the account". */
  action: string;
  onSave: (name: string) => Promise<unknown>;
  onClose: () => void;
}

/** Names or renames something: one field, a save button and a close button. Problems show in place. */
export function NameDialog({ name, onClose, ...props }: NameDialogProps) {
  return (
    <AppDialog isOpen={name !== null} onClose={onClose} title={props.title}>
      {name !== null && <NameForm {...props} initial={name} onClose={onClose} />}
    </AppDialog>
  );
}

function NameForm({
  initial,
  isNew = false,
  label,
  action,
  onSave,
  onClose,
}: Omit<NameDialogProps, "name" | "title"> & { initial: string }) {
  const [name, setName] = useState(initial);
  const { problem, setProblem, needsFix } = useProblem(() => [
    name.trim() ? null : isNew ? "Type a name." : `Type a name, or cancel to keep "${initial}".`,
  ]);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (needsFix()) return;
    const trimmed = name.trim();
    if (trimmed === initial && !isNew) return onClose();
    setSaving(true);
    try {
      await onSave(trimmed);
      onClose();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4">
      <Field label={label} value={name} onChange={setName} autoFocus />
      <Problem message={problem} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={saving}>
          {action}
        </Button>
      </div>
    </form>
  );
}
