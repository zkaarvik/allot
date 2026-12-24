import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type JWTPayload } from "jose";

export const TEST_ACCESS = { teamDomain: "test-team.cloudflareaccess.com", audience: "test-audience" };

/** A stand-in for Cloudflare Access: a key pair, its public key set, and a token signer. */
export async function makeAccess() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256" };
  const keys = createLocalJWKSet({ keys: [jwk] });

  async function token(
    claims: JWTPayload & { email?: string },
    options: { audience?: string; issuer?: string; expiresIn?: string } = {},
  ) {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(options.issuer ?? `https://${TEST_ACCESS.teamDomain}`)
      .setAudience(options.audience ?? TEST_ACCESS.audience)
      .setIssuedAt()
      .setExpirationTime(options.expiresIn ?? "5m")
      .sign(privateKey);
  }

  return { keys, token };
}
