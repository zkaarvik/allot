/**
 * The Content Security Policy Allot is served with (technical design §15): only Allot's own code runs, and the
 * page can only talk to the addresses here, so code that got into it would have nowhere to send the budget.
 * A new outside address the browser uses has to be added here, or it's blocked once deployed.
 */
const POLICY: Record<string, string[]> = {
  "default-src": ["'self'"],
  // Plaid's sign-in window is the one script from elsewhere. Nothing written into the page itself runs.
  "script-src": ["'self'", "https://cdn.plaid.com/link/v2/stable/link-initialize.js"],
  // React Aria and Plaid add <style> elements. Styles can't load anything the other lines don't allow.
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:"],
  "font-src": ["'self'", "data:"],
  // YNAB is read straight from the browser. A deployed Allot always uses Plaid's Production.
  "connect-src": ["'self'", "https://api.ynab.com", "https://production.plaid.com"],
  "frame-src": ["https://cdn.plaid.com"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
};

export const CONTENT_SECURITY_POLICY = Object.entries(POLICY)
  .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
  .join("; ");

/** Cloudflare's `_headers` file: it sends these with every static file, the page included. */
export const HEADERS_FILE = `/*
  Content-Security-Policy: ${CONTENT_SECURITY_POLICY}
  X-Content-Type-Options: nosniff
`;
