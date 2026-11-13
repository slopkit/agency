import { describe, expect, it } from "vitest";
import {
  decrypt,
  encrypt,
  keyFromSecret,
  MissingConsoleSecretError,
  pkcePair,
  sign,
  verifySignature,
} from "./crypto.ts";
import {
  createMemorySessionStore,
  createNullSessionStore,
} from "./sessions.ts";

describe("token encryption", () => {
  const key = keyFromSecret("a-test-secret-that-is-long-enough");

  it("round-trips a token", () => {
    const token = "glpat-0123456789abcdef";
    const sealed = encrypt(key, token);
    expect(sealed).not.toContain(token);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(decrypt(key, sealed)).toBe(token);
  });

  it("uses a fresh IV per value", () => {
    expect(encrypt(key, "same")).not.toBe(encrypt(key, "same"));
  });

  it("refuses a different key", () => {
    const other = keyFromSecret("another-secret-that-is-long-enough");
    expect(() => decrypt(other, encrypt(key, "x"))).toThrow();
  });

  it("refuses a tampered ciphertext", () => {
    const sealed = encrypt(key, "x");
    const parts = sealed.split(".");
    // GCM ciphertext is the keystream XORed with the plaintext, so a short
    // value's encoded bytes differ per IV: rewriting fixed trailing characters
    // can rewrite them to themselves. Flip a byte so the tampering is real.
    const ciphertext = Buffer.from(parts[3], "base64url");
    ciphertext[0] ^= 0xff;
    parts[3] = ciphertext.toString("base64url");
    expect(parts.join(".")).not.toBe(sealed);
    expect(() => decrypt(key, parts.join("."))).toThrow();
  });

  it("requires a real secret", () => {
    expect(() => keyFromSecret("short")).toThrow(MissingConsoleSecretError);
    expect(() => keyFromSecret("")).toThrow(MissingConsoleSecretError);
  });
});

describe("signature", () => {
  const key = keyFromSecret("a-test-secret-that-is-long-enough");

  it("verifies its own signature and rejects another", () => {
    const payload = "state=abc";
    expect(verifySignature(key, payload, sign(key, payload))).toBe(true);
    expect(verifySignature(key, payload, "nope")).toBe(false);
  });
});

describe("pkce", () => {
  it("derives a challenge that is not the verifier", () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier.length).toBeGreaterThan(40);
    expect(challenge).not.toBe(verifier);
  });
});

describe("memory session store", () => {
  it("stores, reads, refreshes and destroys", async () => {
    const store = createMemorySessionStore();
    const created = await store.create({
      userId: 7,
      username: "wsosnowski",
      accessToken: "access-1",
      accessExpiresAt: Date.now() + 60_000,
    });
    expect((await store.get(created.id))?.accessToken).toBe("access-1");

    await store.updateTokens(created.id, {
      accessToken: "access-2",
      accessExpiresAt: Date.now() + 120_000,
    });
    expect((await store.get(created.id))?.accessToken).toBe("access-2");

    await store.destroy(created.id);
    expect(await store.get(created.id)).toBeNull();
  });

  it("does not expose a session by cookie value after destroy", async () => {
    const store = createMemorySessionStore();
    const created = await store.create({
      userId: 1,
      username: "a",
      accessToken: "t",
      accessExpiresAt: Date.now() + 1000,
    });
    await store.destroy(created.id);
    expect(await store.get(`${created.id}x`)).toBeNull();
  });
});

describe("null store", () => {
  it("never grants a session", async () => {
    const store = createNullSessionStore();
    expect(await store.get("anything")).toBeNull();
    await expect(
      store.create({
        userId: 1,
        username: "a",
        accessToken: "t",
        accessExpiresAt: 0,
      }),
    ).rejects.toThrow(/not configured/);
  });
});
