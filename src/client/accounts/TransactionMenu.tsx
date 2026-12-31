import { transactionSharedState, useShareLines } from "../lib/sharing";
import { errorMessage } from "../lib/errorMessage";
import { type RegisterTransaction, useSetCleared, useTransactionWrites } from "../lib/register";
import { showToast } from "../lib/toast";
import { ActionItem, type MenuPoint, PointMenu } from "../ui/Menu";
import { sharedLineIds } from "./selection";
import type { Saved } from "./useSaveDraft";

interface TransactionMenuProps {
  planId: string;
  t: RegisterTransaction;
  at: MenuPoint;
  /** Who it was with and when. */
  label: string;
  onClose: () => void;
  /** For one that waits to be approved and is ready. */
  onApprove?: (() => void) | undefined;
  /** Changes it in its row. Without room for that, there are only its details. */
  onEdit?: (() => void) | undefined;
  onDetails: () => void;
  /** When it has a category to change. */
  onCategory?: (() => void) | undefined;
  /** Whether it can be marked cleared: not while it waits to be approved. */
  clears?: boolean;
  /** Whether it has something to share. */
  shares: boolean;
  /** It was marked cleared or shared, or not, and the registers have been read again. */
  onSaved?: (saved: Saved) => void;
}

/** What can be done with a transaction, from a right click on its row. */
export function TransactionMenu({
  planId,
  t,
  at,
  label,
  onClose,
  onApprove,
  onEdit,
  onDetails,
  onCategory,
  clears = false,
  shares,
  onSaved,
}: TransactionMenuProps) {
  const setCleared = useSetCleared(planId);
  const shareLines = useShareLines(planId).now;
  const writes = useTransactionWrites(planId);
  const shared = transactionSharedState(t.lines);
  const saved = (activityId: string) => onSaved?.({ activityId, transactionIds: [t.id] });
  // The page takes no focus until the menu has gone, and a row changed in place needs it.
  const afterwards = (act: () => void) => () => void requestAnimationFrame(act);
  return (
    <PointMenu at={at} label={label} onClose={onClose}>
      {onApprove && <ActionItem onAction={onApprove}>Approve</ActionItem>}
      {onEdit && <ActionItem onAction={afterwards(onEdit)}>Edit</ActionItem>}
      {onCategory && <ActionItem onAction={afterwards(onCategory)}>Change category</ActionItem>}
      <ActionItem onAction={onDetails}>{onEdit ? "More details" : "Edit"}</ActionItem>
      {/* A reconciled one keeps its mark, as with the keyboard. */}
      {clears && t.cleared !== "reconciled" && (
        <ActionItem onAction={() => setCleared(t, t.cleared === "uncleared", { onSaved: saved })}>
          {t.cleared === "uncleared" ? "Mark as cleared" : "Mark as not cleared"}
        </ActionItem>
      )}
      {/* Once it's on a tab, it's changed in Settle up. */}
      {shares && (shared === null || shared === "to_share") && (
        <ActionItem onAction={() => shareLines(sharedLineIds(t, shared === null), shared === null, saved)}>
          {shared === null ? "Mark as shared" : "Mark as not shared"}
        </ActionItem>
      )}
      <ActionItem
        tone="danger"
        onAction={() =>
          void writes.remove(t.id).catch((error: unknown) => showToast({ message: errorMessage(error), tone: "error" }))
        }
      >
        Delete
      </ActionItem>
    </PointMenu>
  );
}
