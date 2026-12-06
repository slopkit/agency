import { describe, expect, it, vi } from "vitest";
import { createOperatorIdentity } from "./operator-identity.ts";

const ENV = {
  GITLAB_HOST: "gitlab.example",
  KIT_TOKEN_OPERATOR: "operator-pat",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createOperatorIdentity", () => {
  it("matches only the user id behind the operator token", async () => {
    const read = vi.fn(async () => jsonResponse({ id: 7, username: "bot-operator" }));
    const { isOperator } = createOperatorIdentity({ env: ENV, fetch: read, log: () => {} });

    expect(await isOperator({ id: 7, username: "bot-operator" })).toBe(true);
    expect(await isOperator({ id: 8, username: "bot-operator" })).toBe(false);
  });

  it("reads /user once for two notes and sends the operator token", async () => {
    const read = vi.fn(async () => jsonResponse({ id: 7 }));
    const { isOperator } = createOperatorIdentity({ env: ENV, fetch: read, log: () => {} });

    await isOperator({ id: 7 });
    await isOperator({ id: 7 });

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      "https://gitlab.example/api/v4/user",
      expect.objectContaining({
        headers: expect.objectContaining({ "PRIVATE-TOKEN": "operator-pat" }),
        // The shared request shape's budget: an unreachable GitLab ends this
        // read instead of holding the relay's bot exception open forever.
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("re-reads when the token changes, so rotation is a cache miss", async () => {
    const read = vi.fn(async () => jsonResponse({ id: 7 }));
    const env = { ...ENV };
    const { isOperator } = createOperatorIdentity({ env, fetch: read, log: () => {} });

    expect(await isOperator({ id: 7 })).toBe(true);
    env.KIT_TOKEN_OPERATOR = "rotated-pat";
    expect(await isOperator({ id: 7 })).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed read; the next note retries", async () => {
    const read = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ message: "bad gateway" }, 502))
      .mockResolvedValueOnce(jsonResponse({ id: 7 }));
    const logs: string[] = [];
    const { isOperator } = createOperatorIdentity({
      env: ENV,
      fetch: read,
      log: (message) => logs.push(message),
    });

    expect(await isOperator({ id: 7 })).toBe(false);
    expect(await isOperator({ id: 7 })).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(logs.join("\n")).toContain("502");
    expect(logs.join("\n")).not.toContain("operator-pat");
  });

  it("does not cache a thrown read", async () => {
    const read = vi.fn()
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValueOnce(jsonResponse({ id: 7 }));
    const { isOperator } = createOperatorIdentity({ env: ENV, fetch: read, log: () => {} });

    expect(await isOperator({ id: 7 })).toBe(false);
    expect(await isOperator({ id: 7 })).toBe(true);
  });

  it("fails closed with no token and never calls out", async () => {
    const read = vi.fn(async () => jsonResponse({ id: 7 }));
    const logs: string[] = [];
    const { isOperator } = createOperatorIdentity({
      env: { GITLAB_HOST: "gitlab.example" },
      fetch: read,
      log: (message) => logs.push(message),
    });

    expect(await isOperator({ id: 7 })).toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("KIT_TOKEN_OPERATOR unset");
  });

  it("never trusts a username without the operator's id", async () => {
    const read = vi.fn(async () => jsonResponse({ id: 7 }));
    const { isOperator } = createOperatorIdentity({ env: ENV, fetch: read, log: () => {} });

    expect(await isOperator({ username: "bot-operator" })).toBe(false);
    expect(await isOperator(undefined)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("treats a user body without an id as unknown", async () => {
    const read = vi.fn(async () => jsonResponse({ username: "bot-operator" }));
    const { isOperator } = createOperatorIdentity({ env: ENV, fetch: read, log: () => {} });

    expect(await isOperator({ id: 7 })).toBe(false);
  });

  it("compares ids as integers, not as whatever Number() coerces", async () => {
    const read = vi.fn(async () => jsonResponse({ id: 1 }));
    const { isOperator } = createOperatorIdentity({ env: ENV, fetch: read, log: () => {} });

    // `Number(true) === 1`, and user 1 is usually an admin.
    expect(await isOperator({ id: true as unknown as number })).toBe(false);
    expect(await isOperator({ id: 1.5 })).toBe(false);
    // `Number("1e3")` is 1000; a string must be plain digits to count.
    expect(await isOperator({ id: "1e3" })).toBe(false);
    expect(await isOperator({ id: " 1 " })).toBe(false);
    // A numeric string is tolerated: some payload shapes stringify the id.
    expect(await isOperator({ id: "1" })).toBe(true);
  });
});
