import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { closeSettlementUndo, useSettlementUndo } from "../lib/settlementUndo";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";

/** Asks before a settlement is undone, on whichever screen that is (`lib/settlementUndo.ts`). */
export function UndoSettlement() {
  const asked = useSettlementUndo();
  // Going back to another screen leaves the question behind.
  const pathname = useLocation({ select: (l) => l.pathname });
  useEffect(() => closeSettlementUndo, [pathname]);
  return (
    <AppDialog isOpen={asked !== null} onClose={closeSettlementUndo} title="Undo the settlement?">
      {asked && (
        <>
          <p className="font-semibold">{asked.settlement}</p>
          <p className="mt-2">
            The settlement comes out of both plans, and the tab opens again. To put the settlement back, you'd have to
            settle the tab again.
          </p>
          <p className="mt-2 text-slate">An e-Transfer already matched to the settlement stays, to be approved.</p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button onPress={closeSettlementUndo}>Cancel</Button>
            <Button
              saves
              variant="primary"
              onPress={() => {
                closeSettlementUndo();
                asked.undo();
              }}
            >
              Undo
            </Button>
          </div>
        </>
      )}
    </AppDialog>
  );
}
