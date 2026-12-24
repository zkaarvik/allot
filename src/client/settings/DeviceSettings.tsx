/** What Allot keeps in this browser, and removing it. */
import { useState } from "react";
import { plansWithSavedUpload } from "../import/savedUpload";
import { removeDeviceData } from "../lib/deviceData";
import { errorMessage } from "../lib/errorMessage";
import { Button } from "../ui/Button";
import { AppDialog } from "../ui/Dialog";
import { Panel } from "../ui/Panel";
import { Problem } from "../ui/Problem";
import { Section } from "./forms";

export function DeviceSettings() {
  /** Open, and whether this browser holds an import that needs its data to carry on. */
  const [asking, setAsking] = useState<{ importing: boolean } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function remove() {
    setProblem(null);
    setRemoving(true);
    try {
      await removeDeviceData();
    } catch (error) {
      setProblem(errorMessage(error));
      setRemoving(false);
    }
  }
  const ask = async () => {
    setProblem(null);
    setAsking({ importing: (await plansWithSavedUpload()).length > 0 });
  };

  return (
    <Section
      id="device"
      about="What Allot keeps in this browser. It isn't encrypted, so anyone who can use this browser can read it."
    >
      <Panel className="flex flex-col items-start gap-3 py-4">
        <ul className="flex list-disc flex-col gap-1 pl-5">
          <li>Recent parts of your plans, to read without a connection. Allot stops using them after a week.</li>
          <li>The data of a YNAB import, until the import finishes.</li>
          <li>Your YNAB access token, if you chose to remember it.</li>
          <li>Layout choices, such as column widths.</li>
        </ul>
        <Button onPress={() => void ask()}>Remove data from this device</Button>
      </Panel>
      <AppDialog
        isOpen={asking !== null}
        onClose={() => !removing && setAsking(null)}
        title="Remove Allot's data from this device?"
      >
        <div className="flex flex-col gap-3">
          <p>Your plans stay in Allot, and other devices aren't changed. Allot closes in every tab of this browser.</p>
          {asking?.importing && (
            <p className="font-semibold text-negative">
              This browser holds the data of a YNAB import. If that import isn't finished, it has to start over.
            </p>
          )}
          <Problem message={problem} />
        </div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button isDisabled={removing} onPress={() => setAsking(null)}>
            Cancel
          </Button>
          <Button variant="primary" isDisabled={removing} onPress={() => void remove()}>
            Remove data
          </Button>
        </div>
      </AppDialog>
    </Section>
  );
}
