import { MINUS } from "../../domain/money";

const negative = new RegExp(`(${MINUS}\\S+)`);

/**
 * A sentence whose negative amounts never break after the minus. A browser would put "−" at the end of one line and
 * "$9.00" on the next, where it reads as positive.
 */
export function UnbrokenAmounts({ text }: { text: string }) {
  return text.split(negative).map((part, i) =>
    // What the pattern matched is every second part.
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
