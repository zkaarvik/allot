/** The YNAB access token typed on the import and update screens, and whether this device remembers it. */
import { useCallback, useState } from "react";
import { rememberedToken, rememberToken } from "./rememberedToken";
import { YnabError } from "./ynabApi";

export function useYnabToken() {
  const [text, setText] = useState(() => rememberedToken() ?? "");
  const [remember, setRemember] = useState(() => rememberedToken() !== null);
  /** The last token YNAB took. */
  const [taken, setTaken] = useState(rememberedToken);
  const [known, setKnown] = useState(() => rememberedToken() !== null);
  const token = text.trim();
  /** After a request failed: a remembered token YNAB no longer takes needs replacing, so say where to get one. */
  const failed = useCallback((error: unknown) => {
    if (error instanceof YnabError && error.needsToken) setKnown(false);
  }, []);
  return {
    token,
    text,
    setText,
    remember,
    setRemember: (on: boolean) => {
      setRemember(on);
      // Ticked after YNAB took it: kept now, since it may not be sent again here.
      rememberToken(on && token === taken ? token : null);
    },
    /** It was remembered from before, so there's no need to say where to get one. */
    known,
    failed,
    /** YNAB took the token, so it's worth keeping, if that's what the person chose. */
    accepted: () => {
      setTaken(token);
      rememberToken(remember ? token : null);
    },
  };
}

export type YnabToken = ReturnType<typeof useYnabToken>;
