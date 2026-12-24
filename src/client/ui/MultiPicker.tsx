import { Button as AriaButton, Dialog, DialogTrigger } from "react-aria-components";
import { Checkbox } from "./Checkbox";
import { Popover } from "./Popover";
import { cx } from "./cx";
import { inputClass, labelClass, slimInputClass } from "./fieldStyles";

interface MultiPickerProps {
  label: string;
  /** What none picked means: "All accounts". */
  all: string;
  options: { id: string; name: string; note?: string | undefined }[];
  value: string[];
  onChange: (ids: string[]) => void;
  /** Small and without a visible label, for a row of filters. Outlined once it leaves something out. */
  slim?: boolean;
  className?: string;
}

/** Picks several from a list; none picked means all. */
export function MultiPicker({ label, all, options, value, onChange, slim, className }: MultiPickerProps) {
  const picked = new Set(value);
  const summary =
    value.length === 0
      ? all
      : value.length === 1
        ? (options.find((o) => o.id === value[0])?.name ?? "1 chosen")
        : slim
          ? `${value.length} ${label.toLowerCase()}`
          : `${value.length} chosen`;
  return (
    <div className={cx("flex min-w-0 flex-col gap-1", className ?? (slim ? undefined : "w-[200px]"))}>
      <span className={slim ? "sr-only" : labelClass} id={`${label}-label`}>
        {label}
      </span>
      <DialogTrigger>
        <AriaButton
          aria-labelledby={`${label}-label ${label}-value`}
          className={cx(
            slim
              ? cx(slimInputClass, value.length > 0 ? "border-edge-strong font-semibold" : "border-transparent")
              : inputClass,
            "flex items-center justify-between gap-2 text-left data-focus-visible:border-ink",
          )}
        >
          <span id={`${label}-value`} className="truncate">
            {summary}
          </span>
          <svg aria-hidden="true" viewBox="0 0 16 16" className={cx("flex-none", slim ? "size-3.5" : "size-4")}>
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </AriaButton>
        <Popover offset={4} className="w-[300px] rounded-control bg-chalk p-2 text-ink shadow-pop outline-none">
          <Dialog aria-label={label} className="outline-none">
            <div className="mb-1 flex justify-between gap-2 px-1">
              <button type="button" className="text-small font-semibold underline" onClick={() => onChange([])}>
                {all}
              </button>
              {value.length > 0 && <span className="text-small text-slate">{value.length} chosen</span>}
            </div>
            <div className="flex max-h-[320px] flex-col gap-2 overflow-y-auto p-1">
              {options.map((o) => (
                <Checkbox
                  key={o.id}
                  isSelected={picked.has(o.id)}
                  onChange={(on) => onChange(on ? [...value, o.id] : value.filter((id) => id !== o.id))}
                >
                  {o.name}
                  {o.note && <span className="ml-1.5 text-small text-slate">{o.note}</span>}
                </Checkbox>
              ))}
            </div>
          </Dialog>
        </Popover>
      </DialogTrigger>
    </div>
  );
}
