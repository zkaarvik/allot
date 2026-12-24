/** The YNAB access token, with where to get one and whether to remember it. Importing and updating both use it. */
import type { FormEvent } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { inputClass, labelClass } from "../ui/fieldStyles";
import type { YnabToken } from "./useYnabToken";

interface Props {
  ynab: YnabToken;
  busy: boolean;
  /** The button's label. */
  action: string;
  primary?: boolean;
  /** The button writes to the plan. */
  saves?: boolean;
  onSubmit: () => void;
}

export function TokenForm({ ynab, busy, action, primary = true, saves = false, onSubmit }: Props) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (ynab.token && !busy) onSubmit();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {!ynab.known && (
        <p>
          In YNAB, open{" "}
          <a
            href="https://app.ynab.com/settings/developer"
            target="_blank"
            rel="noreferrer"
            className="font-semibold underline"
          >
            Account settings, then Developer settings
          </a>
          . Choose New token, then copy the token here.
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <TextField
          value={ynab.text}
          onChange={ynab.setText}
          type="password"
          isDisabled={busy}
          className="flex min-w-[220px] flex-1 flex-col gap-1"
        >
          <Label className={labelClass}>YNAB access token</Label>
          <Input autoComplete="off" spellCheck={false} className={inputClass} />
        </TextField>
        <Button
          type="submit"
          saves={saves}
          variant={primary ? "primary" : "secondary"}
          isDisabled={!ynab.token || busy}
        >
          {action}
        </Button>
      </div>
      <Checkbox
        isSelected={ynab.remember}
        onChange={ynab.setRemember}
        isDisabled={busy}
        description="Saves entering it each time you update from YNAB. Anyone who uses this browser could then read your YNAB plans."
      >
        Remember the token on this device
      </Checkbox>
      <p className="text-small text-slate">
        The token goes from this browser straight to YNAB, never to Allot's server.
      </p>
    </form>
  );
}
