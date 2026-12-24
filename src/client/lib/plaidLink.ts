/**
 * Plaid Link in the browser (technical design §9.4). Plaid's own script, loaded on first use from
 * Plaid's CDN, as react-plaid-link does, without the extra package.
 *
 * OAuth banks leave Allot for the bank's site and come back to /plaid/oauth. Before opening Link, the
 * session (its token, and what it was for) is kept in sessionStorage so that page can re-open Link
 * with `receivedRedirectUri` and finish.
 */
const SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";

interface PlaidHandler {
  open(): void;
  exit(options?: { force: boolean }): void;
  destroy(): void;
}

interface PlaidLinkMetadata {
  institution?: { institution_id: string; name: string } | null;
  accounts?: { mask?: string | null }[];
  link_session_id?: string;
  /** onExit only: where in Link the person stopped. */
  status?: string | null;
  request_id?: string;
}

interface PlaidExitError {
  error_code: string;
  display_message: string | null;
  error_message: string;
}

declare global {
  interface Window {
    Plaid?: {
      create(options: {
        token: string;
        receivedRedirectUri?: string;
        onSuccess(publicToken: string, metadata: PlaidLinkMetadata): void;
        onExit(error: PlaidExitError | null, metadata: PlaidLinkMetadata): void;
      }): PlaidHandler;
    };
  }
}

let loading: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.Plaid) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      reject(new Error("Plaid's sign-in window couldn't load. Check the connection and try again."));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** What a Link session was opened for: a new link, or signing in again to an existing one. */
export type PlaidLinkPurpose = { kind: "new" } | { kind: "update"; connectionId: string };

export interface StoredLinkSession {
  planId: string;
  token: string;
  purpose: PlaidLinkPurpose;
}

const STORAGE_KEY = "allot.plaidLink";

export function rememberLinkSession(session: StoredLinkSession) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

export function storedLinkSession(): StoredLinkSession | null {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredLinkSession;
  } catch {
    return null;
  }
}

export function forgetLinkSession() {
  sessionStorage.removeItem(STORAGE_KEY);
}

export type PlaidLinkOutcome =
  | {
      kind: "success";
      publicToken: string;
      institutionId: string | null;
      accountMasks: string[];
      linkSessionId: string | null;
    }
  /** Closed without finishing; `message` when Plaid said why. */
  | { kind: "exit"; message: string | null };

/**
 * Opens Plaid Link and waits for it to close. Pass `receivedRedirectUri` when coming back from an
 * OAuth bank.
 */
export async function openPlaidLink(token: string, receivedRedirectUri?: string): Promise<PlaidLinkOutcome> {
  await loadScript();
  const Plaid = window.Plaid;
  if (!Plaid) throw new Error("Plaid's sign-in window couldn't load. Check the connection and try again.");
  return new Promise((resolve) => {
    const handler = Plaid.create({
      token,
      ...(receivedRedirectUri ? { receivedRedirectUri } : {}),
      onSuccess(publicToken, metadata) {
        handler.destroy();
        resolve({
          kind: "success",
          publicToken,
          institutionId: metadata.institution?.institution_id ?? null,
          accountMasks: (metadata.accounts ?? []).flatMap((a) => (a.mask ? [a.mask] : [])),
          linkSessionId: metadata.link_session_id ?? null,
        });
      },
      onExit(error, metadata) {
        handler.destroy();
        // What Plaid support asks for (its launch checklist): the session, and the error if there was one.
        if (error)
          console.warn(
            JSON.stringify({
              plaidLinkExit: error.error_code,
              link_session_id: metadata.link_session_id ?? null,
              request_id: metadata.request_id ?? null,
              status: metadata.status ?? null,
            }),
          );
        resolve({ kind: "exit", message: error ? (error.display_message ?? error.error_message) : null });
      },
    });
    handler.open();
  });
}
