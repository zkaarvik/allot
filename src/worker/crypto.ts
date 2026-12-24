/**
 * Bank access tokens at rest (technical design §9.4): AES-256-GCM with `TOKEN_ENC_KEY` (32 random
 * bytes, base64). The connection's ID is bound in as additional data, so a token copied onto another
 * connection's row won't decrypt. Stored as `v1.<iv>.<ciphertext>`, both base64.
 */
const VERSION = "v1";

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

async function key(env: Pick<Env, "TOKEN_ENC_KEY">): Promise<CryptoKey> {
  const raw = env.TOKEN_ENC_KEY ? fromBase64(env.TOKEN_ENC_KEY) : null;
  if (!raw || raw.length !== 32) {
    throw new Error("TOKEN_ENC_KEY isn't set to 32 bytes in base64, so bank links can't be stored.");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptToken(
  env: Pick<Env, "TOKEN_ENC_KEY">,
  connectionId: string,
  token: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(connectionId) },
    await key(env),
    new TextEncoder().encode(token),
  );
  return `${VERSION}.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

export async function decryptToken(
  env: Pick<Env, "TOKEN_ENC_KEY">,
  connectionId: string,
  stored: string,
): Promise<string> {
  const [version, iv, sealed] = stored.split(".");
  if (version !== VERSION || !iv || !sealed) throw new Error("A stored bank token isn't in a form Allot knows.");
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(iv), additionalData: new TextEncoder().encode(connectionId) },
      await key(env),
      fromBase64(sealed),
    );
    return new TextDecoder().decode(opened);
  } catch {
    throw new Error("A stored bank token doesn't decrypt with TOKEN_ENC_KEY.");
  }
}
