import type { Ref } from "react";
import { Button as AriaButton, type ButtonProps as AriaButtonProps } from "react-aria-components";
import { useReadOnly } from "../lib/connection";
import { cx } from "./cx";

export type ButtonVariant =
  /** The one main action in a view: "Assign $412.00", "Approve 2 transactions". */
  | "primary"
  /** Other actions beside it. */
  | "secondary"
  /** One action per row, such as Approve, where a filled button would be too loud. */
  | "outline"
  /** Settle up, and an action on a dark surface, such as Undo in a toast. */
  | "coin"
  /** Low-emphasis actions in a list or header. */
  | "quiet";

interface ButtonProps extends Omit<AriaButtonProps, "className"> {
  variant?: ButtonVariant;
  size?: keyof typeof sizes;
  /** Pressing it saves a change (or opens what does), so it's off while Allot can't reach the server. */
  saves?: boolean;
  className?: string;
  ref?: Ref<HTMLButtonElement>;
}

const variants: Record<ButtonVariant, string> = {
  primary: "bg-ink font-bold text-on-ink data-hovered:bg-ink/90",
  secondary: "bg-raised font-semibold text-ink data-hovered:bg-raised/70",
  outline: "border-2 border-ink bg-raised font-bold text-ink data-hovered:bg-ink/5",
  coin: "bg-marigold font-bold text-coin-text data-hovered:bg-marigold-light",
  // It often fills its row's height, so its focus ring stays inside.
  quiet: "bg-transparent font-semibold text-ink data-hovered:bg-ink/5 focus-visible:-outline-offset-2",
};

/** The same answer to the pointer, for a link, which isn't React Aria's. */
const linkHover: Record<ButtonVariant, string> = {
  primary: "hover:bg-ink/90",
  secondary: "hover:bg-raised/70",
  outline: "hover:bg-ink/5",
  coin: "hover:bg-marigold-light",
  quiet: "hover:bg-ink/5",
};

const sizes = {
  medium: "min-h-11 px-4 py-2.5 sm:min-h-8 sm:px-3 sm:py-1",
  small: "min-h-10 px-3.5 py-1.5 text-[0.875rem] sm:min-h-7 sm:px-2.5 sm:py-0.5 sm:text-small",
};

const shape = "inline-flex items-center justify-center gap-2 rounded-control transition-colors";

/** For a link that looks like a button, because it's the next step: "Open the plan". It goes somewhere, so it stays a link. */
export function buttonLinkClass(variant: ButtonVariant = "secondary", size: keyof typeof sizes = "medium"): string {
  return cx(
    shape,
    "outline-none focus-visible:outline-2 focus-visible:outline-focus",
    variants[variant],
    linkHover[variant],
    sizes[size],
  );
}

/**
 * Allot's button, on React Aria's Button for keyboard, press and focus behaviour.
 * Labels say what the button does, to what: "Approve 2 transactions", never "OK" (product plan §3.2).
 */
export function Button({
  variant = "secondary",
  size = "medium",
  saves = false,
  className,
  isDisabled,
  ...props
}: ButtonProps) {
  const readOnly = useReadOnly();
  return (
    <AriaButton
      {...props}
      isDisabled={isDisabled || (saves && readOnly)}
      className={cx(
        shape,
        "cursor-default data-pressed:scale-[0.98] data-disabled:opacity-50",
        variants[variant],
        sizes[size],
        className,
      )}
    />
  );
}
