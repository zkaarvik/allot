/** The line icons more than one screen uses. They're drawn in the text's colour, and what's beside them says what they mean. */

interface IconProps {
  /** Its size, and anything else. */
  className?: string;
}

function Line({ d, width = 2, className = "size-4 flex-none" }: IconProps & { d: string; width?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className={className}>
      <path d={d} fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Opens a list or more of something. */
export const ArrowDown = (props: IconProps) => <Line d="M4 6l4 4 4-4" {...props} />;

/** Goes somewhere, or turns down as a section opens. */
export const ArrowRight = (props: IconProps) => <Line d="M6 3l5 5-5 5" {...props} />;

/** Goes back. */
export const ArrowLeft = (props: IconProps) => <Line d="M10 3 5 8l5 5" {...props} />;

/** Closes, empties or removes. */
export const Cross = (props: IconProps) => <Line d="M4 4l8 8M12 4l-8 8" {...props} />;

/** The tick on something chosen. */
export const Check = (props: IconProps) => <Line d="M3 8.5 6.5 12 13 4.5" width={2.4} {...props} />;

/** The tick in a mark: done, or all well. */
export const Tick = (props: IconProps) => <Line d="M3.5 8.5l3 3 6-7" width={2.2} {...props} />;

/** A small arrow before a row that opens, which turns down as it does. */
export function RowArrow({ className }: IconProps) {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className={className}>
      <path
        d="M4.5 2.5 8 6l-3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
