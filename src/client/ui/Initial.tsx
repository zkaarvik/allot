import { cx } from "./cx";

/** Whose something is: the first letter of their name in a circle, marigold for you and sage for the other person. */
export function Initial({
  name,
  you,
  className = "size-6 text-small sm:size-5",
}: {
  name: string;
  you: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      title={name}
      className={cx(
        "grid flex-none place-items-center rounded-full font-display font-extrabold",
        you ? "bg-marigold text-coin-text" : "bg-sage text-ink",
        className,
      )}
    >
      {name.slice(0, 1)}
    </span>
  );
}
