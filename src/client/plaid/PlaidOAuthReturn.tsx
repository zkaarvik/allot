import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { DEFAULT_TIME_ZONE } from "../../domain/months";
import { ChooseFeeds, type Linked } from "../accounts/LinkBankDialog";
import {
  completeLink,
  finishUpdateLink,
  refreshAfterBackgroundSync,
  refreshLinks,
  syncFailed,
  syncSummary,
} from "../lib/connections";
import { errorMessage } from "../lib/errorMessage";
import { usePageTitle } from "../lib/pageTitle";
import { planKeys } from "../lib/plan";
import { forgetLinkSession, openPlaidLink, storedLinkSession } from "../lib/plaidLink";
import { PlanSettingsContext, PlanSettingsFor } from "../lib/planSettings";
import { useToday } from "../lib/thisMonth";
import { showToast } from "../lib/toast";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";
import { Problem } from "../ui/Problem";

/**
 * Where an OAuth bank sends the person back (technical design §9.4, /plaid/oauth). Plaid Link opens
 * again with this page's address as `receivedRedirectUri`, using the session kept before leaving, and
 * finishes the link or the sign-in there.
 */
export function PlaidOAuthReturn() {
  usePageTitle("Back from your bank");
  const [planId] = useState(() => storedLinkSession()?.planId ?? null);
  // With no session there's only a message to show, in no plan's currency.
  if (!planId) {
    return (
      <PlanSettingsContext.Provider value={{ currency: "CAD", timeZone: DEFAULT_TIME_ZONE }}>
        <OAuthReturn />
      </PlanSettingsContext.Provider>
    );
  }
  return (
    <PlanSettingsFor planId={planId}>
      <OAuthReturn />
    </PlanSettingsFor>
  );
}

function OAuthReturn() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const today = useToday();
  const [session] = useState(storedLinkSession);
  const [linked, setLinked] = useState<Linked | null>(null);
  const [problem, setProblem] = useState<string | null>(
    session ? null : "This sign-in has expired. Link the bank again.",
  );
  const started = useRef(false);

  const backToAccounts = () =>
    session
      ? void navigate({ to: "/plans/$planId/accounts", params: { planId: session.planId } })
      : void navigate({ to: "/" });

  const finish = useEffectEvent(() => {
    if (!session || started.current) return;
    started.current = true;
    void (async () => {
      try {
        const outcome = await openPlaidLink(session.token, window.location.href);
        forgetLinkSession();
        if (outcome.kind === "exit") {
          if (outcome.message) setProblem(outcome.message);
          else backToAccounts();
          return;
        }
        if (session.purpose.kind === "new") {
          setLinked(await completeLink(session.planId, "plaid", outcome.publicToken, outcome));
          void refreshLinks(queryClient, session.planId);
        } else {
          const { sync } = await finishUpdateLink(session.planId, session.purpose.connectionId);
          showToast({
            message: sync ? syncSummary("The bank", sync) : "Signed in again. The link is still paused.",
            tone: sync && syncFailed(sync) ? "error" : "info",
          });
          if (sync?.background) refreshAfterBackgroundSync(queryClient, session.planId);
          void queryClient.invalidateQueries({ queryKey: planKeys.all(session.planId) });
          backToAccounts();
        }
      } catch (error) {
        setProblem(errorMessage(error));
      }
    })();
  });
  // Runs once, on arrival.
  useEffect(() => finish(), []);

  if (linked && session) {
    return (
      <AppDialog isOpen onClose={backToAccounts} title="Link a bank" size="medium">
        <ChooseFeeds planId={session.planId} linked={linked} bankToday={today} onClose={backToAccounts} />
      </AppDialog>
    );
  }
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-6">
      <h1 className="font-display text-title font-semibold">Back from your bank</h1>
      {problem ? (
        <>
          <Problem message={problem} />
          <div>
            <Button onPress={backToAccounts}>Go to accounts</Button>
          </div>
        </>
      ) : (
        <p className="text-slate">Finishing the link with Plaid…</p>
      )}
    </main>
  );
}
