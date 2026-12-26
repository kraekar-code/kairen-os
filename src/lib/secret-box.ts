import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encryption at rest for the tokens Kairen keeps of other services:
 * AES-256-GCM under a key derived with HKDF-SHA256 from AUTH_SECRET, the
 * server secret Auth.js already requires. Each use passes its own `info`, so
 * no two share a key. No new environment variable: a deployment that signs
 * people in has the key. Rotating AUTH_SECRET makes the sealed tokens
 * unreadable: the connections then ask for a reconnect.
 *
 * A sealed value is `v1.<base64url(iv ‖ tag ‖ ciphertext)>`, and its
 * additional data names what it is (`<connection id>:access`), so a sealed
 * token copied onto another record or field does not open.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

/** HKDF-SHA256 of the server secret; `info` separates the keys of different uses. */
export function deriveKey(secret: string, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "kairen", info, 32));
}

export function sealSecret(plaintext: string, key: Buffer, context: string): string {
  if (key.length !== 32) throw new SecretBoxError("The encryption key must be 32 bytes");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const sealed = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url")}`;
}

/** The plaintext; throws `SecretBoxError` when the value was altered, sealed under another key, or for another context. */
export function openSecret(sealed: string, key: Buffer, context: string): string {
  const [version, body, ...rest] = sealed.split(".");
  if (version !== VERSION || !body || rest.length) throw new SecretBoxError("Not a sealed value");
  const raw = Buffer.from(body, "base64url");
  if (raw.length < IV_BYTES + TAG_BYTES) throw new SecretBoxError("Not a sealed value");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretBoxError("The sealed value does not open with this key: altered, or sealed under another AUTH_SECRET");
  }
}
