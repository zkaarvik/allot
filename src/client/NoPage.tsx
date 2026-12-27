import { linkOptions, useNavigate, useParams, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { showToast } from "./lib/toast";

/** The nearest screen to an address with no page, and what to say on opening it. */
function nearest(planId: string | undefined, pathname: string) {
  if (!planId) return { link: linkOptions({ to: "/" }), message: "There's no page at that address." };
  if (pathname.split("/")[3] === "accounts")
    return {
      link: linkOptions({ to: "/plans/$planId/accounts", params: { planId } }),
      message: "There's no page at that address, so your accounts opened instead.",
    };
  return {
    link: linkOptions({ to: "/plans/$planId", params: { planId } }),
    message: "There's no page at that address, so the plan opened instead.",
  };
}

/** For an address with no page, such as an old bookmark: opens the nearest screen, and says so. */
export function NoPage() {
  const { planId } = useParams({ strict: false });
  const pathname = useLocation({ select: (l) => l.pathname });
  // Worked out once: the address changes before this goes.
  const [{ link, message }] = useState(() => nearest(planId, pathname));
  const navigate = useNavigate();
  useEffect(() => {
    showToast({ message });
    // In place of the address with no page, so Back doesn't return to it.
    void navigate({ ...link, replace: true });
  }, [link, message, navigate]);
  return null;
}
