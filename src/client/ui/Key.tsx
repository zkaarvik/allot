import type { ReactNode } from "react";

/** A shortcut's key and what it does, for a line of hints. */
export function Key({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      {keys.map((key) => (
        <kbd
          key={key}
          className="min-w-[18px] rounded-round border border-approve-edge px-1 text-center font-sans font-semibold text-ink"
        >
          {key}
        </kbd>
      ))}
      {children}
    </span>
  );
}
