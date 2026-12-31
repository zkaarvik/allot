import { type FormEvent, useId, useState } from "react";
import { NAME_MAX } from "../../domain/limits";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { LimitReached } from "../ui/LimitReached";

interface AddFormProps {
  field: string;
  onAdd: (name: string) => Promise<unknown>;
  onClose: () => void;
  className?: string;
}

/** The name of a new group or category. It stays open after adding one, ready for the next. */
export function AddForm({ field, onAdd, onClose, className }: AddFormProps) {
  const [name, setName] = useState("");
  const limitId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    const adding = name.trim();
    if (!adding) return;
    // Empty at once, so the next name can be typed and added while this one saves.
    setName("");
    try {
      await onAdd(adding);
    } catch {
      // The toast says what went wrong. The name comes back to be fixed, unless the next one is being typed.
      setName((typed) => typed || adding);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className={cx("flex flex-col gap-1", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <input
          autoFocus
          aria-label={field}
          placeholder={field}
          aria-describedby={name.length >= NAME_MAX ? limitId : undefined}
          value={name}
          maxLength={NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onClose()}
          className="h-9 min-w-0 flex-1 rounded-tab bg-raised px-3 outline-none focus-visible:outline-2 focus-visible:outline-focus"
        />
        <Button type="submit" variant="primary" size="small" isDisabled={!name.trim()}>
          Add
        </Button>
        <Button variant="quiet" size="small" onPress={onClose}>
          Close
        </Button>
      </div>
      <LimitReached value={name} id={limitId} />
    </form>
  );
}
