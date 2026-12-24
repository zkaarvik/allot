/**
 * The YNAB access token. It's kept in memory until Allot is closed or loaded again, and in this browser's
 * storage only when someone ticks "Remember the token on this device".
 */
const KEY = "allot-ynab-token";

let taken: string | null = null;

/** The last token YNAB took since Allot was opened. */
export function keepToken(token: string | null) {
  taken = token;
}

/** The token to use without asking for one, if there is one. */
export const currentToken = () => taken ?? rememberedToken();

export function rememberedToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Keeps the token in this browser, or with null forgets it. */
export function rememberToken(token: string | null) {
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch {
    // A private window may refuse: it's asked for again next time.
  }
}
