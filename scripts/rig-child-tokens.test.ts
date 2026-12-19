import { describe, expect, it } from "vitest";
import { runRigTokens } from "./rig-child-tokens.ts";

type Call = { method: string; path: string; auth: string | null; body: unknown };

function fakeRuntime(tokens: Array<Record<string, unknown>> = []) {
  const calls: Call[] = [];
  let next = 0;
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({
      method,
      path: url.pathname,
      auth: new Headers(init?.headers).get("authorization"),
      body,
    });
    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), { status });
    if (method === "GET" && url.pathname === "/v1/tokens") return json(200, { tokens });
    if (method === "POST" && url.pathname === "/v1/tokens") {
      next++;
      return json(201, { id: `j${next}`, token: `rigjwt1.t${next}` });
    }
    if (method === "PUT") return new Response(null, { status: 204 });
    return json(404, {});
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

function run(argv: string[], env: Record<string, string>, rt: ReturnType<typeof fakeRuntime>) {
  const out: string[] = [];
  const err: string[] = [];
  const done = runRigTokens(argv, { RIG_RUNTIME_URL: "https://rig.example/", ...env }, {
    fetch: rt.fetch,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { done, out, err };
}

describe("rig-child-tokens", () => {
  it("mints Agency's root with the administrative token", async () => {
    const rt = fakeRuntime();
    const { done, out } = run(["root"], { RIG_RUNTIME_TOKEN: "admin" }, rt);
    await done;
    expect(rt.calls[0]).toMatchObject({
      method: "POST",
      path: "/v1/tokens",
      auth: "Bearer admin",
      body: {
        label: "agency",
        scopes: ["session:create", "acp", "tokens:mint", "secrets:write"],
        copyBag: false,
      },
    });
    expect((rt.calls[0]!.body as { agents: string[] }).agents).toContain("agency-developer");
    expect((rt.calls[0]!.body as { agents: string[] }).agents).toContain("agency-operator");
    expect(out).toEqual(["RIG_AGENCY_TOKEN=rigjwt1.t1"]);
  });

  it("mints one child per role with the PAT in its bag", async () => {
    const rt = fakeRuntime();
    const { done, out } = run(
      ["mint", "developer", "reviewer"],
      { RIG_AGENCY_TOKEN: "root", KIT_TOKEN_DEVELOPER: "pat-d", KIT_TOKEN_REVIEWER: "pat-r" },
      rt,
    );
    await done;
    expect(rt.calls.map((c) => `${c.method} ${c.path} ${c.auth}`)).toEqual([
      "GET /v1/tokens Bearer root",
      "POST /v1/tokens Bearer root",
      "PUT /v1/tokens/j1/secrets/GITLAB_TOKEN Bearer root",
      "POST /v1/tokens Bearer root",
      "PUT /v1/tokens/j2/secrets/GITLAB_TOKEN Bearer root",
    ]);
    expect(rt.calls[1]!.body).toEqual({
      label: "agency/developer",
      scopes: ["session:create", "acp"],
      agents: ["agency-developer"],
      copyBag: false,
    });
    expect(rt.calls[2]!.body).toEqual({ value: "pat-d" });
    expect(out).toEqual([
      "RIG_TOKEN_DEVELOPER=rigjwt1.t1",
      "RIG_TOKEN_REVIEWER=rigjwt1.t2",
    ]);
  });

  it("also writes GITHUB_TOKEN on GitHub", async () => {
    const rt = fakeRuntime();
    await run(
      ["mint", "tester"],
      { RIG_AGENCY_TOKEN: "root", KIT_TOKEN_TESTER: "pat", KIT_FORGE: "github" },
      rt,
    ).done;
    expect(rt.calls.filter((c) => c.method === "PUT").map((c) => c.path)).toEqual([
      "/v1/tokens/j1/secrets/GITLAB_TOKEN",
      "/v1/tokens/j1/secrets/GITHUB_TOKEN",
    ]);
  });

  it("refuses a role without a PAT, and one that already has a child", async () => {
    await expect(
      run(["mint", "developer"], { RIG_AGENCY_TOKEN: "root" }, fakeRuntime()).done,
    ).rejects.toThrow(/no PAT for developer/);
    const taken = fakeRuntime([{ id: "j9", label: "agency/developer", parent: "j0" }]);
    await expect(
      run(["mint", "developer"], { RIG_AGENCY_TOKEN: "root", KIT_TOKEN_DEVELOPER: "p" }, taken)
        .done,
    ).rejects.toThrow(/already has a live child/);
    expect(taken.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("syncs a rotated PAT into the live child's bag", async () => {
    const rt = fakeRuntime([
      { id: "j0", label: "agency" },
      { id: "j8", label: "agency/developer", parent: "j0", revoked: true },
      { id: "j9", label: "agency/developer", parent: "j0" },
    ]);
    const { done, err } = run(
      ["sync", "developer", "planner"],
      { RIG_AGENCY_TOKEN: "root", KIT_TOKEN_DEVELOPER: "new-pat" },
      rt,
    );
    await done;
    expect(rt.calls.filter((c) => c.method === "PUT")).toEqual([
      expect.objectContaining({
        path: "/v1/tokens/j9/secrets/GITLAB_TOKEN",
        body: { value: "new-pat" },
      }),
    ]);
    expect(err).toContain("skip planner: no live child (mint it first)");
  });

  it("rejects an unknown role and command", async () => {
    await expect(
      run(["mint", "nobody"], { RIG_AGENCY_TOKEN: "root" }, fakeRuntime()).done,
    ).rejects.toThrow(/unknown role nobody/);
    await expect(run(["bogus"], { RIG_AGENCY_TOKEN: "root" }, fakeRuntime()).done)
      .rejects.toThrow(/usage/);
  });
});
