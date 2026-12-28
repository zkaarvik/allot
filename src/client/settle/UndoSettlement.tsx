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
            This removes the settlement from both plans and reopens the tab. Any matched e-Transfer will need approval.
          </p>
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
