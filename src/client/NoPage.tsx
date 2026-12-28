import { Link, useLocation, useParams } from "@tanstack/react-router";
import { useWide } from "./accounts/rows";
import { usePageTitle } from "./lib/pageTitle";
import { settingsItemAt } from "./settings/sections";
import { buttonLinkClass } from "./ui/Button";

/** What an address with no page shows. In a plan, it's inside what's around the plan's other screens. */
export function NoPage() {
  const { planId } = useParams({ strict: false });
  const pathname = useLocation({ select: (l) => l.pathname });
  // Accounts and Settings already have a <main> around their screens.
  const inMain =
    planId !== undefined && (pathname.split("/")[3] === "accounts" || settingsItemAt(pathname) !== undefined);
  return <NotFound planId={planId} inMain={inMain} />;
}

interface NotFoundProps {
  /** The plan it's in, which "Go home" stays in. Without one, that opens the person's own plan. */
  planId?: string | undefined;
  /** There's a <main> around it already. */
  inMain?: boolean;
}

/** The 404 page, also for a plan or an account that isn't there. */
export function NotFound({ planId, inMain = false }: NotFoundProps) {
  const wide = useWide();
  usePageTitle("Page not found");
  const Around = inMain ? "div" : "main";
  return (
    <Around className="flex flex-col items-center px-6 py-[max(4rem,16vh)] text-center">
      {/* The zero is the logo's coin, which drops into place. */}
      <div
        aria-hidden="true"
        className="flex items-center gap-2 font-display text-[8rem] leading-none font-extrabold select-none"
      >
        <span>4</span>
        <span className="size-24 animate-[coin-land_700ms_both] rounded-full border-4 border-coin-edge bg-marigold shadow-[inset_0_0_0_6px_var(--color-marigold-light)]" />
        <span>4</span>
      </div>
      <h1 className="mt-4 font-display text-[1.5rem] leading-tight font-bold">Page not found</h1>
      {/* As the home page does, a phone opens the plan's accounts. */}
      <Link
        {...(planId === undefined
          ? { to: "/" }
          : { to: wide ? "/plans/$planId" : "/plans/$planId/accounts", params: { planId } })}
        className={`${buttonLinkClass("primary")} mt-6`}
      >
        Go home
      </Link>
    </Around>
  );
}
