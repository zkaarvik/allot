import { type ReactNode, useEffect, useRef, useState } from "react";
import { cx } from "./cx";
import { rowRule } from "./Panel";

/**
 * A row that opens in place, as a register's row does: `display` is what it shows closed, and `edit` the form
 * that takes its place, given a way to close. Without `edit` it's only shown. Focus comes back to the row once
 * its form closes.
 */
export function OpenRow({
  label,
  display,
  note,
  edit,
  open: openFromOutside = false,
  onClose,
  className,
  cue = "Change",
}: {
  /** What pressing it does, for screen readers: "Change the rule for costco". */
  label: string;
  display: ReactNode;
  note?: ReactNode;
  edit?: ((close: () => void) => ReactNode) | undefined;
  /** Opens it from elsewhere, such as a button that adds one. */
  open?: boolean;
  onClose?: () => void;
  className?: string;
  /** The word at the end that says it can be changed; null for an arrow, in a long list where the word would repeat. */
  cue?: string | null;
}) {
  const [open, setOpen] = useState(openFromOutside);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const close = () => {
    setOpen(false);
    onClose?.();
  };

  return (
    <li className={cx("py-1", rowRule())}>
      {open && edit ? (
        <div className="py-2">{edit(close)}</div>
      ) : (
        <>
          {edit ? (
            <button
              ref={button}
              type="button"
              aria-label={label}
              aria-expanded={false}
              onClick={() => setOpen(true)}
              className="group/row -mx-2.5 flex min-h-11 sm:min-h-9 w-[calc(100%+1.25rem)] cursor-default items-center gap-2 rounded-tab px-2.5 py-1.5 text-left outline-none hover:bg-raised focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className={cx("min-w-0 flex-1", className)}>{display}</span>
              {cue === null ? (
                <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 flex-none text-slate">
                  <path
                    d="M6 3l5 5-5 5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <span className="w-14 flex-none text-right text-small font-semibold text-slate group-hover/row:text-ink">
                  {cue}
                </span>
              )}
            </button>
          ) : (
            <div className="flex min-h-11 sm:min-h-9 items-center py-1.5 pr-16 sm:py-1">
              <span className={cx("min-w-0 flex-1", className)}>{display}</span>
            </div>
          )}
          {note && <p className="-mt-0.5 pb-1.5 text-small text-slate">{note}</p>}
        </>
      )}
    </li>
  );
}
