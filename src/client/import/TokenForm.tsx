/** The YNAB access token, with where to get one and whether to remember it. Importing and updating both use it. */
import type { FormEvent } from "react";
import { Input, Label, TextField } from "react-aria-components";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/cx";
import { inputClass, labelClass } from "../ui/fieldStyles";
import type { YnabToken } from "./useYnabToken";

/** Where YNAB makes access tokens. */
export const YNAB_TOKENS = "https://app.ynab.com/settings/developer";

interface Props {
  ynab: YnabToken;
  busy: boolean;
  /** The button's label. */
  action: string;
  /** The button writes to the plan. */
  saves?: boolean;
  onSubmit: () => void;
}

export function TokenForm({ ynab, busy, action, saves = false, onSubmit }: Props) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (ynab.token && !busy) onSubmit();
  }
  if (ynab.ready)
    return (
      <form onSubmit={submit} className="flex flex-col items-start gap-3">
        <Button type="submit" saves={saves} variant="primary" isDisabled={busy}>
          {action}
        </Button>
        <p className="flex flex-wrap items-center gap-x-1 text-small text-slate">
          {ynab.remember
            ? "Uses the YNAB access token saved on this device."
            : "Uses the YNAB access token you entered. Allot forgets it when it's closed."}
          <Button variant="quiet" size="small" aria-label="Change the token" isDisabled={busy} onPress={ynab.change}>
            Change
          </Button>
        </p>
      </form>
    );
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p>
        In YNAB, open{" "}
        <a href={YNAB_TOKENS} target="_blank" rel="noreferrer" className="font-semibold underline">
          Account settings, then Developer settings
        </a>
        . Choose New token, then copy the token here.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <TextField
          value={ynab.text}
          onChange={ynab.setText}
          isDisabled={busy}
          className="flex min-w-[220px] flex-1 flex-col gap-1"
        >
          <Label className={labelClass}>YNAB access token</Label>
          {/* Not a password field, or browsers and password managers offer to save the token, or fill in a login. */}
          <Input
            type="text"
            name="ynab-access-token"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-bwignore
            data-lpignore="true"
            className={cx(inputClass, "[-webkit-text-security:disc]")}
          />
        </TextField>
        <Button type="submit" saves={saves} variant="primary" isDisabled={!ynab.token || busy}>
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
      {ynab.keep && (
        <Button variant="quiet" size="small" className="self-start" onPress={ynab.keep}>
          Keep using the last token
        </Button>
      )}
    </form>
  );
}
