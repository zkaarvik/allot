import type { Connection } from "../lib/connections";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";
import type { useLinkActions } from "./useLinkActions";

/** Pause syncing or remove the link (T3), naming the bank and what each choice does. */
export function RemoveLinkDialog({
  link,
  isOpen,
  onClose,
  actions,
}: {
  link: Connection;
  isOpen: boolean;
  onClose: () => void;
  actions: ReturnType<typeof useLinkActions>;
}) {
  const paused = link.status === "paused";
  const atPlaid = link.provider === "plaid";
  return (
    <AppDialog isOpen={isOpen} onClose={onClose} title={`Pause or remove ${link.institutionName}`} size="medium">
      <div className="flex flex-col gap-4">
        <p>Your accounts and transactions stay either way.</p>
        {!paused && (
          <section className="flex flex-col gap-2 rounded-control bg-raised/50 p-3">
            <h3 className="font-semibold">Pause syncing</h3>
            <p className="text-small text-slate">Resuming brings in what you missed.</p>
            <div>
              <Button
                isDisabled={actions.busy}
                onPress={() => {
                  actions.pause.mutate();
                  onClose();
                }}
              >
                Pause syncing
              </Button>
            </div>
          </section>
        )}
        <section className="flex flex-col gap-2 rounded-control bg-raised/50 p-3">
          <h3 className="font-semibold">Remove the link</h3>
          <p className="text-small text-slate">
            {atPlaid
              ? "Deletes the login. This can't be undone, and the removed link still counts toward the Plaid limit."
              : "Deletes the login. This can't be undone."}
          </p>
          <div>
            <Button
              isDisabled={actions.busy}
              onPress={() => {
                actions.remove.mutate(undefined, { onSuccess: onClose });
              }}
            >
              {actions.remove.isPending ? "Removing…" : "Remove"}
            </Button>
          </div>
        </section>
        <div className="flex justify-end">
          <Button variant="quiet" onPress={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </AppDialog>
  );
}
