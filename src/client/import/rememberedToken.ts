/** The YNAB access token, kept in this browser only when someone ticks "Remember on this device". */
const KEY = "allot-ynab-token";

export function rememberedToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Keeps the token, or with null forgets it. */
export function rememberToken(token: string | null) {
  try {
    if (token) localStorage.setItem(KEY, token);
    else localStorage.removeItem(KEY);
  } catch {
    // A private window may refuse: it's asked for again next time.
  }
}
