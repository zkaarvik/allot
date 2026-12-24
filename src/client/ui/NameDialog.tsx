import { type FormEvent, useState } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { errorMessage } from "../lib/errorMessage";
import { Button } from "./Button";
import { AppDialog } from "./Dialog";
import { inputClass, labelClass } from "./fieldStyles";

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
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setProblem(isNew ? "Type a name." : `Type a name, or cancel to keep "${initial}".`);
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
      <TextField value={name} onChange={setName} autoFocus className="flex flex-col gap-1">
        <Label className={labelClass}>{label}</Label>
        <Input autoComplete="off" maxLength={100} onFocus={(e) => e.currentTarget.select()} className={inputClass} />
      </TextField>
      {problem && (
        <p role="alert" className="text-negative">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onPress={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={saving}>
          {action}
        </Button>
      </div>
    </form>
  );
}
