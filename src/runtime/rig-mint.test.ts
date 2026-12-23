import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGENCY_TENANT,
  forgetOperatorControlTokens,
  mintOperatorControlToken,
  OPERATOR_CONTROL_REUSE_MS,
  mintRigToken,
  OPERATOR_CONTROL_TTL_MS,
} from "./rig-mint.ts";

function answering(status: number, body: unknown) {
  return vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }))
  );
}

describe("mintRigToken", () => {
  it("posts the request as the bearer and returns the minted token", async () => {
    const fetchFn = answering(201, { id: "t1", token: "child" });
    await expect(
      mintRigToken("https://rig.example/", "admin", { label: "x", scopes: [] }, fetchFn),
    ).resolves.toEqual({ id: "t1", token: "child" });
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://rig.example/v1/tokens");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer admin");
    expect(JSON.parse(String(init?.body))).toEqual({ label: "x", scopes: [] });
  });

  it("throws with the runtime's status when it refuses", async () => {
    await expect(
      mintRigToken("https://rig.example", "t", { label: "x", scopes: [] }, answering(403, {})),
    ).rejects.toThrow(/403/);
  });
});

describe("mintOperatorControlToken", () => {
  beforeEach(() => forgetOperatorControlTokens());

  it("reuses one token for the reuse window, then mints the next", async () => {
    const env = { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv;
    let n = 0;
    const fetchFn = vi.fn(() => {
      n += 1;
      return Promise.resolve(new Response(JSON.stringify({ id: `t${n}`, token: `control-${n}` }), { status: 201 }));
    });
    let clock = 1_000;
    const now = () => clock;
    expect(await mintOperatorControlToken(env, fetchFn, now)).toBe("control-1");
    clock += OPERATOR_CONTROL_REUSE_MS - 1;
    expect(await mintOperatorControlToken(env, fetchFn, now)).toBe("control-1");
    clock += 1;
    expect(await mintOperatorControlToken(env, fetchFn, now)).toBe("control-2");
    // Another tenant never gets this tenant's token.
    expect(
      await mintOperatorControlToken({ ...env, KIT_RUNTIME_TENANT_LABEL: "hosted/acme" }, fetchFn, now),
    ).toBe("control-3");
  });

  it("hands out a hosted tenant's premade managing token without minting", async () => {
    const fetchFn = vi.fn();
    await expect(
      mintOperatorControlToken(
        { RIG_RUNTIME_URL: "https://rig.example", KIT_RUNTIME_CONTROL_TOKEN: "manage" } as NodeJS.ProcessEnv,
        fetchFn,
      ),
    ).resolves.toBe("manage");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("mints a scope-less token that manages Agency's sessions only", async () => {
    const fetchFn = answering(201, { id: "t1", token: "control" });
    await expect(
      mintOperatorControlToken(
        { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv,
        fetchFn,
      ),
    ).resolves.toBe("control");
    expect(JSON.parse(String(fetchFn.mock.calls[0]![1]?.body))).toEqual({
      label: "agency/operator-control",
      scopes: [],
      manages: [AGENCY_TENANT],
      ttlMs: OPERATOR_CONTROL_TTL_MS,
      copyBag: false,
    });
  });

  it("mints nothing without the runtime pair", async () => {
    const fetchFn = answering(201, { id: "t1", token: "control" });
    await expect(
      mintOperatorControlToken({ RIG_RUNTIME_URL: "https://rig.example" } as NodeJS.ProcessEnv, fetchFn),
    ).resolves.toBeUndefined();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("answers undefined when the runtime refuses, so the session still starts", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      mintOperatorControlToken(
        { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv,
        answering(400, { error: "manages" }),
      ),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
