/** The YNAB access token on the import and update screens: the one in use, or the one being typed. */
import { useCallback, useState } from "react";
import { currentToken, keepToken, rememberedToken, rememberToken } from "./rememberedToken";
import { YnabError } from "./ynabApi";

export function useYnabToken() {
  const [text, setText] = useState(() => currentToken() ?? "");
  const [remember, setRemember] = useState(() => rememberedToken() !== null);
  /** There's one to use, so it isn't asked for. */
  const [ready, setReady] = useState(() => currentToken() !== null);
  const token = text.trim();
  /** After a request failed: a token YNAB doesn't take is forgotten, and asked for again. */
  const failed = useCallback(
    (error: unknown) => {
      if (!(error instanceof YnabError && error.needsToken)) return;
      if (token === currentToken()) keepToken(null);
      if (token === rememberedToken()) rememberToken(null);
      setReady(false);
    },
    [token],
  );
  /** YNAB took the token, so it's worth keeping, for as long as the person chose. */
  const accepted = useCallback(() => {
    keepToken(token);
    rememberToken(remember ? token : null);
    setReady(true);
  }, [token, remember]);
  return {
    token,
    text,
    setText,
    remember,
    setRemember: (on: boolean) => {
      setRemember(on);
      if (!on) rememberToken(null);
    },
    ready,
    /** Asks for another token. */
    change: () => {
      setText("");
      setReady(false);
    },
    /** Goes back to the one there was, after `change`. Null when there's none. */
    keep:
      !ready && currentToken() !== null
        ? () => {
            setText(currentToken() ?? "");
            setReady(true);
          }
        : null,
    failed,
    accepted,
  };
}

export type YnabToken = ReturnType<typeof useYnabToken>;
