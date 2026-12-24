/**
 * One end of a report's custom range. A date field gives a whole date for a half-typed year ("0002" on
 * the way to "2026"), so a typed date waits for Enter or for leaving the field. One chosen from the
 * browser's calendar applies straight away.
 */
import { useRef, useState } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { slimInputClass } from "../ui/fieldStyles";

export function RangeDate({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (date: string) => void;
}) {
  // What's in the field while it's being typed; null when it shows the range's own date.
  const [draft, setDraft] = useState<string | null>(null);
  const typing = useRef(false);
  const apply = () => {
    typing.current = false;
    setDraft(null);
    if (draft && draft !== value) onChange(draft);
  };
  return (
    <TextField
      value={draft ?? value}
      onChange={(date) => {
        if (typing.current || !date) setDraft(date);
        else {
          setDraft(null);
          onChange(date);
        }
      }}
      className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-1.5"
    >
      <Label className="text-small text-slate">{label}</Label>
      <Input
        type="date"
        // Four digits to a year: without this Chrome takes six.
        max="9999-12-31"
        className={`${slimInputClass} sm:w-[140px] border-transparent`}
        onPointerDown={() => (typing.current = false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") apply();
          else typing.current = true;
        }}
        onBlur={apply}
      />
    </TextField>
  );
}
