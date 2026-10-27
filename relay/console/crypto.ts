/**
 * Console primitives: token encryption, opaque cookie ids, PKCE helpers.
 *
 * The relay holds per-user GitLab tokens, so they never leave the server in
 * plaintext: `encrypt` is AES-256-GCM with a per-value IV and the key derived
 * from KIT_CONSOLE_SECRET.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const KEY_SALT = "slopkit-console-v1";

export class MissingConsoleSecretError extends Error {
  constructor() {
    super("KIT_CONSOLE_SECRET is not set");
    this.name = "MissingConsoleSecretError";
  }
}

export function keyFromSecret(secret: string): Buffer {
  if (!secret || secret.trim().length < 16) throw new MissingConsoleSecretError();
  return scryptSync(secret.trim(), KEY_SALT, 32);
}

export function encrypt(key: Buffer, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${
    ciphertext.toString("base64url")
  }`;
}

export function decrypt(key: Buffer, value: string): string {
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("malformed ciphertext");
  }
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ciphertext = Buffer.from(parts[3], "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
    .toString("utf8");
}

/** Raw session ids live only in the cookie; the store keeps this hash. */
export function hashId(rawId: string): string {
  return createHash("sha256").update(rawId).digest("hex");
}

export function newSessionId(): string {
  return randomBytes(32).toString("base64url");
}

export function sign(key: Buffer, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function verifySignature(
  key: Buffer,
  payload: string,
  signature: string,
): boolean {
  const expected = Buffer.from(sign(key, payload));
  const got = Buffer.from(signature);
  if (expected.length !== got.length) return false;
  return timingSafeEqual(expected, got);
}

/** PKCE (RFC 7636, S256). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function randomState(): string {
  return randomBytes(16).toString("base64url");
}

/** Constant-time compare for short opaque strings (route tokens, states). */
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
