import { useState } from "react";

/**
 * The problem a form shows. `wrongNow` says what its fields have wrong as they are now, first to last. A problem to
 * fix in them goes once that no longer has it, and a different one waits for the next save. Any other, such as the
 * server's refusal, stays until it's replaced.
 */
export function useProblem(wrongNow: () => (string | null)[]) {
  const [found, setFound] = useState<{ message: string; inFields: boolean } | null>(null);
  const fixed = found !== null && found.inFields && !wrongNow().includes(found.message);
  // Forgotten rather than hidden, so emptying the field again doesn't bring it back.
  if (fixed) setFound(null);
  const askToFix = (message: string) => setFound({ message, inFields: true });
  return {
    problem: fixed ? null : (found?.message ?? null),
    setProblem: (message: string | null) => setFound(message === null ? null : { message, inFields: false }),
    /** Shows a problem that `wrongNow` has, until it doesn't. */
    askToFix,
    /** Whether the fields have something wrong. If so, shows the first, until it's fixed. */
    needsFix: () => {
      const first = wrongNow().find((message) => message !== null);
      if (first === undefined) return false;
      askToFix(first);
      return true;
    },
  };
}
