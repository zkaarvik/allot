import { NAME_MAX } from "../../domain/limits";

/**
 * Says that a field is full, read out as it appears: the browser drops whatever is typed or pasted past the
 * limit without a sign. The field takes `maxLength={NAME_MAX}`, and `id` as its description.
 */
export function LimitReached({ value, id }: { value: string; id: string }) {
  return value.length >= NAME_MAX ? (
    <p id={id} role="alert" className="text-small text-slate">
      The limit is {NAME_MAX} characters.
    </p>
  ) : null;
}
