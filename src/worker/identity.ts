import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/**
 * Cloudflare Access verification (technical design §5).
 *
 * Access sits in front of the whole hostname, but the Worker checks the Access token on every
 * API request as well, so a gap in the Access setup can't expose the app.
 */

export interface AccessConfig {
  /** For example "myteam.cloudflareaccess.com". */
  teamDomain: string;
  /** The Access application's audience (AUD) tag. */
  audience: string;
}

export class AccessError extends Error {}

const keySets = new Map<string, JWTVerifyGetKey>();

/** Access's public signing keys for a team, fetched and cached by jose. */
export function accessKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    keySets.set(teamDomain, keys);
  }
  return keys;
}

/**
 * Verifies a `Cf-Access-Jwt-Assertion` token and returns the signed-in person's email, lowercased.
 * Throws an AccessError when the token is missing, invalid, expired, or for another application.
 */
export async function verifyAccessToken(
  token: string | undefined,
  config: AccessConfig,
  keys: JWTVerifyGetKey = accessKeys(config.teamDomain),
): Promise<string> {
  if (!token) throw new AccessError("The request has no Cloudflare Access token.");
  let payload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer: `https://${config.teamDomain}`,
      audience: config.audience,
    }));
  } catch (cause) {
    console.error("Cloudflare Access token rejected", cause);
    throw new AccessError(rejectionMessage(cause), { cause });
  }
  const email = payload["email"];
  if (typeof email !== "string" || email === "") {
    throw new AccessError("The Cloudflare Access token has no email.");
  }
  return email.toLowerCase();
}

/**
 * Says which Access setting to check when a token is rejected. Only people Access has already let
 * through see these messages, and they name settings, never their values.
 */
function rejectionMessage(cause: unknown): string {
  const { code, claim } = (cause ?? {}) as { code?: string; claim?: string };
  if (code === "ERR_JWT_EXPIRED") {
    return "Your Cloudflare Access sign-in has expired. Reload the page to sign in again.";
  }
  if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && claim === "aud") {
    return "The Cloudflare Access token is for a different Access application. Check that the Worker's ACCESS_AUD secret is this application's AUD tag.";
  }
  if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && claim === "iss") {
    return "The Cloudflare Access token is from a different Zero Trust team. Check that the Worker's ACCESS_TEAM_DOMAIN secret is your team domain.";
  }
  if (
    code === "ERR_JWKS_NO_MATCHING_KEY" ||
    code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" ||
    code?.startsWith("ERR_JWKS")
  ) {
    return "Allot couldn't check the Cloudflare Access token against the signing keys of the team in ACCESS_TEAM_DOMAIN. Check that this secret is your team domain.";
  }
  if (cause instanceof TypeError) {
    return "Allot couldn't fetch Cloudflare Access's signing keys. Check that the Worker's ACCESS_TEAM_DOMAIN secret is your team domain.";
  }
  return "The Cloudflare Access token isn't valid.";
}

/** Accepts the team domain with or without "https://" and a trailing slash. */
export function normalizeTeamDomain(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

/** Reads the Access settings from the environment, or returns null when they're missing. */
export function accessConfig(env: Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD">): AccessConfig | null {
  const teamDomain = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN ?? "");
  const audience = env.ACCESS_AUD?.trim();
  return teamDomain && audience ? { teamDomain, audience } : null;
}

export function isDevelopment(env: Pick<Env, "ENVIRONMENT">): boolean {
  return env.ENVIRONMENT === "development";
}
