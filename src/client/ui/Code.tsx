import type { ReactNode } from "react";

/** A command, file or folder name in a sentence: on a tint, and sized to sit with the letters around it. */
export function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded-tab bg-nav box-decoration-clone px-1.5 py-0.5 font-mono text-[0.875em] break-words text-ink">
      {children}
    </code>
  );
}

/** A command to run, on a line of its own. A long one wraps, so none of it is out of sight. */
export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="rounded-control bg-nav px-3 py-2 font-mono text-small break-words whitespace-pre-wrap text-ink">
      <code>{children}</code>
    </pre>
  );
}
