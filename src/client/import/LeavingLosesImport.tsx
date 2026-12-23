/** Asks before leaving an import this browser couldn't keep: carrying on later would mean starting over. */
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";

export function LeavingLosesImport({ loses }: { loses: boolean }) {
  const losesRef = useRef(loses);
  useEffect(() => {
    losesRef.current = loses;
  }, [loses]);
  const blocker = useBlocker({
    // The check that follows a finished import is the import's own next page.
    shouldBlockFn: ({ next }) => losesRef.current && !next.pathname.endsWith("/import/report"),
    enableBeforeUnload: () => losesRef.current,
    withResolver: true,
  });
  return (
    <AppDialog isOpen={blocker.status === "blocked"} onClose={() => blocker.reset?.()} title="Leave the import?">
      <p>This browser can't keep the import's data. If you leave now, the import has to start over.</p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onPress={() => blocker.proceed?.()}>Leave</Button>
        <Button variant="primary" onPress={() => blocker.reset?.()}>
          Stay on this page
        </Button>
      </div>
    </AppDialog>
  );
}
