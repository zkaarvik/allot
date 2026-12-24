import { Input, Label, TextField } from "react-aria-components";
import { inputClass, labelClass } from "./fieldStyles";

/** A text field with its name above it. */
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
      <Input
        autoComplete="off"
        maxLength={100}
        placeholder={placeholder}
        inputMode={inputMode}
        onFocus={(e) => e.currentTarget.select()}
        className={inputClass}
      />
      {description && <p className="text-small text-slate">{description}</p>}
    </TextField>
  );
}
