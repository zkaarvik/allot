import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cx } from "./cx";
import { ArrowLeft } from "./icons";

/** Goes back to the screen this one opens from, by its name. */
export function BackLink({
  to,
  planId,
  page,
  className,
  children,
}: {
  to: "/plans/$planId/settings" | "/plans/$planId/settle" | "/plans/$planId/settle/all";
  planId: string;
  /** The page of a list to go back to, when it isn't the first. */
  page?: number | undefined;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      params={{ planId }}
      search={page ? { page } : {}}
      className={cx(
        "inline-flex min-h-11 items-center gap-1 self-start rounded-tab font-semibold outline-none focus-visible:outline-2 focus-visible:outline-focus sm:min-h-8",
        className,
      )}
    >
      <ArrowLeft />
      {children}
    </Link>
  );
}
