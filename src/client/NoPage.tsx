import { Link, useLocation, useParams } from "@tanstack/react-router";
import { usePageTitle } from "./lib/pageTitle";
import { settingsItemAt } from "./settings/sections";
import { Panel } from "./ui/Panel";

const linkStyle = "mt-4 inline-block font-semibold underline";

/** What an address with no page shows. In a plan, it's inside what's around the plan's other screens. */
export function NoPage() {
  usePageTitle("Page not found");
  const { planId } = useParams({ strict: false });
  const pathname = useLocation({ select: (l) => l.pathname });
  const heading = <h1 className="font-display text-hero font-bold">Page not found</h1>;
  if (!planId)
    return (
      <main className="mx-auto max-w-md px-6 py-16">
        {heading}
        <Link to="/" className={linkStyle}>
          Open your own plan
        </Link>
      </main>
    );

  const inAccounts = pathname.split("/")[3] === "accounts";
  // Accounts and Settings already have a <main> around their screens.
  const Around = inAccounts || settingsItemAt(pathname) !== undefined ? "div" : "main";
  return (
    <Around>
      <Panel>
        {heading}
        <Link to={inAccounts ? "/plans/$planId/accounts" : "/plans/$planId"} params={{ planId }} className={linkStyle}>
          {inAccounts ? "Open all accounts" : "Open the plan"}
        </Link>
      </Panel>
    </Around>
  );
}
