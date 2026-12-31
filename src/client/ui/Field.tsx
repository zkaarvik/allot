import { useId } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { NAME_MAX } from "../../domain/limits";
import { inputClass, labelClass } from "./fieldStyles";
import { LimitReached } from "./LimitReached";

/** A text field with its name above it. */
export function Field({
  label,
  value,
  onChange,
  placeholder,
  description,
  inputMode,
  autoFocus = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  description?: string;
  inputMode?: "decimal";
  autoFocus?: boolean;
}) {
  const limitId = useId();
  return (
    <TextField
      value={value}
      onChange={onChange}
      autoFocus={autoFocus}
      aria-describedby={value.length >= NAME_MAX ? limitId : undefined}
      className="flex flex-col gap-1"
    >
      <Label className={labelClass}>{label}</Label>
      <Input
        autoComplete="off"
        maxLength={NAME_MAX}
        placeholder={placeholder}
        inputMode={inputMode}
        onFocus={(e) => e.currentTarget.select()}
        className={inputClass}
      />
      <LimitReached value={value} id={limitId} />
      {description && <p className="text-small text-slate">{description}</p>}
    </TextField>
  );
}
