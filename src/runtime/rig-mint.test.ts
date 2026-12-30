import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGENCY_TENANT,
  mintOperatorControlToken,
  mintRigToken,
  OPERATOR_CONTROL_TTL_MS,
  refreshOperatorControlToken,
  resetOperatorControlCache,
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
  it("mints one token per session, for a day, labelled with the session, and logs its id", async () => {
    const env = { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv;
    let n = 0;
    const fetchFn = vi.fn((_url: string | URL | Request, _init?: RequestInit) => {
      n += 1;
      return Promise.resolve(new Response(JSON.stringify({ id: `t${n}`, token: `control-${n}` }), { status: 201 }));
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await mintOperatorControlToken(env, fetchFn, "agency-operator-a")).toBe("control-1");
    expect(await mintOperatorControlToken(env, fetchFn, "agency-operator-a")).toBe("control-2");
    expect(OPERATOR_CONTROL_TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(JSON.parse(String(fetchFn.mock.calls[0]![1]?.body))).toMatchObject({
      label: "agency/operator-control/agency-operator-a",
      ttlMs: OPERATOR_CONTROL_TTL_MS,
    });
    expect(log).toHaveBeenCalledWith("operator control token minted label=agency/operator-control/agency-operator-a id=t1");
    // Another tenant's operator manages that tenant's sessions only.
    await mintOperatorControlToken({ ...env, KIT_RUNTIME_TENANT_LABEL: "hosted/acme" }, fetchFn, "x");
    expect(JSON.parse(String(fetchFn.mock.calls[2]![1]?.body)).manages).toEqual(["label:hosted/acme"]);
    log.mockRestore();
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

describe("refreshOperatorControlToken", () => {
  beforeEach(() => resetOperatorControlCache());
  afterEach(() => vi.useRealTimers());

  it("mints once for a burst of hits and again once less than 12 h is left", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let mints = 0;
    const fetchFn = vi.fn((url: string | URL | Request) => {
      if (String(url).endsWith("/v1/tokens")) mints++;
      return Promise.resolve(
        String(url).endsWith("/v1/tokens")
          ? new Response(JSON.stringify({ id: `t${mints}`, token: "fresh" }), { status: 201 })
          : new Response("{}", { status: 201 }),
      );
    });
    const env = { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv;
    const session = { id: "s1", name: "agency-operator-a" };
    const burst = await Promise.all(Array.from({ length: 20 }, () => refreshOperatorControlToken(env, session, fetchFn)));
    expect(burst.filter(Boolean)).toHaveLength(1);
    expect(mints).toBe(1);
    vi.setSystemTime(new Date("2026-12-24T11:59:00Z"));
    expect(await refreshOperatorControlToken(env, session, fetchFn)).toBe(false);
    expect(mints).toBe(1);
    vi.setSystemTime(new Date("2026-12-24T12:01:00Z"));
    expect(await refreshOperatorControlToken(env, session, fetchFn)).toBe(true);
    expect(mints).toBe(2);
    // Another session is its own window.
    expect(await refreshOperatorControlToken(env, { id: "s2", name: "agency-operator-b" }, fetchFn)).toBe(true);
    log.mockRestore();
  });

  it("counts the token minted at create time, and tries again after a failed upload", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let upload = 500;
    const fetchFn = vi.fn((url: string | URL | Request) => Promise.resolve(
      String(url).endsWith("/v1/tokens")
        ? new Response(JSON.stringify({ id: "t", token: "fresh" }), { status: 201 })
        : new Response("x", { status: upload }),
    ));
    const env = { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv;
    expect(await refreshOperatorControlToken(env, { id: "s1", name: "a" }, fetchFn)).toBe(false);
    upload = 201;
    expect(await refreshOperatorControlToken(env, { id: "s1", name: "a" }, fetchFn)).toBe(true);
    await mintOperatorControlToken(env, fetchFn, "b");
    const before = fetchFn.mock.calls.length;
    expect(await refreshOperatorControlToken(env, { id: "s2", name: "b" }, fetchFn)).toBe(false);
    expect(fetchFn.mock.calls.length).toBe(before);
    log.mockRestore();
    error.mockRestore();
  });

  it("mints a fresh token and uploads it into the session with the administrative token", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = vi.fn((url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Promise.resolve(
        String(url).endsWith("/v1/tokens")
          ? new Response(JSON.stringify({ id: "t9", token: "fresh" }), { status: 201 })
          : new Response("{}", { status: 201 }),
      );
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = { RIG_RUNTIME_URL: "https://rig.example/", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv;
    expect(await refreshOperatorControlToken(env, { id: "s1", name: "agency-operator-a" }, fetchFn)).toBe(true);
    expect(calls[1]?.url).toBe("https://rig.example/v1/sessions/s1/files?path=kit%2Fsession-control-token");
    expect(new Headers(calls[1]?.init?.headers).get("authorization")).toBe("Bearer admin");
    expect(new Headers(calls[1]?.init?.headers).get("content-type")).toBe("application/octet-stream");
    expect(calls[1]?.init?.body).toBe("fresh");
    log.mockRestore();
  });

  it("does nothing with a hosted tenant's premade token or without the runtime pair", async () => {
    const fetchFn = vi.fn();
    expect(await refreshOperatorControlToken(
      { RIG_RUNTIME_URL: "https://rig.example", KIT_RUNTIME_CONTROL_TOKEN: "manage" } as NodeJS.ProcessEnv,
      { id: "s1", name: "n" },
      fetchFn,
    )).toBe(false);
    expect(await refreshOperatorControlToken({} as NodeJS.ProcessEnv, { id: "s1", name: "n" }, fetchFn)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("logs and answers false when the upload is refused", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchFn = vi.fn((url: string | URL | Request) => Promise.resolve(
      String(url).endsWith("/v1/tokens")
        ? new Response(JSON.stringify({ id: "t9", token: "fresh" }), { status: 201 })
        : new Response("no", { status: 404 }),
    ));
    expect(await refreshOperatorControlToken(
      { RIG_RUNTIME_URL: "https://rig.example", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv,
      { id: "s1", name: "n" },
      fetchFn,
    )).toBe(false);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/not refreshed for n: HTTP 404/));
    log.mockRestore();
    error.mockRestore();
  });
});
