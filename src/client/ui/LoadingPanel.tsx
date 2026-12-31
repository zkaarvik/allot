import { useReadOnly } from "../lib/connection";
import { Panel } from "./Panel";

/**
 * Stands in for a screen's panel while what goes in it loads. `className` gives its height, so what's below moves less
 * when it arrives. Without a connection nothing arrives, so it says why it's empty, and is only as tall as that.
 */
export function LoadingPanel({ className }: { className: string }) {
  if (!useReadOnly()) return <Panel aria-busy="true" className={className} />;
  return (
    <Panel>
      <p className="text-slate">Not saved on this device.</p>
    </Panel>
  );
}
