import { describe, expect, it, vi } from "vitest";
import { rootLabels, runStaleSessions, staleSessions, tenantOf } from "./stale-agency-sessions.ts";

const tokens = [
  { id: "root", label: "agency" },
  { id: "dev", label: "agency/developer", parent: "root" },
  { id: "old", label: "agency/reviewer", parent: "root", revoked: true },
  { id: "acme", label: "hosted/acme" },
  { id: "other", label: "someone-else" },
  { id: "orphan", label: "agency/tester", parent: "gone" },
];
const sessions = [
  { id: "s1", name: "agency-1-2-developer", tokenJti: "dev" },
  { id: "s2", name: "agency-1-2-reviewer", tokenJti: "old" },
  { id: "s3", name: "agency-operator-1-2" },
  { id: "s4", name: "agency-1-3-tester", triggerKey: "agency-tester:gitlab-agency:x" },
  { id: "s5", name: "agency-1-4-planner", tokenJti: "other" },
  { id: "s6", name: "agency-1-2-developer", tokenJti: "acme" },
  { id: "s7", name: "agency-steward-2026-12-23", creatorToken: "opaque1" },
  { id: "s8", name: "agency-1-5-tester", tokenJti: "orphan" },
  { id: "s9", name: "gawk-1" },
  { id: "s10", name: "gh-7.agency-1-2-developer", tokenJti: "acme" },
  { id: "s11", name: "gh-7.agency-operator-1-2" },
];

describe("staleSessions", () => {
  it("spares Agency's and hosted tenants' sessions and opaque tokens'", () => {
    expect(staleSessions(sessions, tokens).map((s) => s.id)).toEqual(["s2", "s3", "s4", "s5", "s8", "s11"]);
  });

  it("names each session's tenant", () => {
    const roots = rootLabels(tokens);
    expect(sessions.map((s) => tenantOf(s, roots))).toEqual([
      "label:agency",
      "jwt:old (revoked or unknown)",
      "operator",
      "trigger:agency-tester:gitlab-agency:x",
      "label:someone-else",
      "label:hosted/acme",
      "token:opaque1",
      "jwt:orphan (revoked or unknown)",
      "operator",
      "label:hosted/acme",
      "operator",
    ]);
  });
});

describe("runStaleSessions", () => {
  // Every role but the steward has a child token, as on the main relay.
  const env = {
    RIG_RUNTIME_URL: "https://rig.test/", RIG_RUNTIME_TOKEN: "admin",
    RIG_TOKEN_REVIEWER: "jwt-reviewer", RIG_TOKEN_OPERATOR: "jwt-operator", RIG_TOKEN_TESTER: "jwt-tester",
    RIG_TOKEN_PLANNER: "jwt-planner",
  } as NodeJS.ProcessEnv;
  const withSteward = [...sessions, { id: "s12", name: "agency-steward-2026-12-24" }];
  /** The runtime: the planner's token still reaches s5's name (it was renamed onto it). */
  const fake = () => vi.fn((url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://rig.test", "");
    if (path === "/v1/tokens") return Promise.resolve(Response.json({ tokens }));
    if (path === "/v1/sessions") return Promise.resolve(Response.json({ sessions: withSteward }));
    if (init?.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    if (path.startsWith("/v1/sessions/by-name/")) {
      const bearer = new Headers(init?.headers).get("authorization");
      return Promise.resolve(new Response(null, { status: bearer === "Bearer jwt-planner" ? 200 : 403 }));
    }
    return Promise.resolve(new Response("no", { status: 404 }));
  });

  it("lists only the stuck ones, each with its reason, and deletes nothing by default", async () => {
    const fetchFn = fake();
    const out: string[] = [];
    const err: string[] = [];
    await runStaleSessions([], env, { fetch: fetchFn, out: (l) => out.push(l), err: (l) => err.push(l) });
    expect(out.map((l) => l.split("\t")[0])).toEqual(["s2", "s3", "s4", "s8", "s11"]);
    expect(out[0]).toContain("jwt:old");
    expect(out[0]).toContain("RIG_TOKEN_REVIEWER gets 403 for this name");
    expect(err.find((l) => l.includes("s12"))).toMatch(/^spared .*RIG_TOKEN_STEWARD is unset here/);
    expect(err.find((l) => l.includes("\ts5\t") || l.startsWith("spared s5"))).toMatch(/RIG_TOKEN_PLANNER reaches it/);
    expect(fetchFn.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("deletes only the stuck ones with --delete: never a hosted tenant's, nor an admin-made steward's", async () => {
    const fetchFn = fake();
    await runStaleSessions(["--delete"], env, { fetch: fetchFn, out: () => {}, err: () => {} });
    const deleted = fetchFn.mock.calls
      .filter(([, init]) => init?.method === "DELETE")
      .map(([url]) => String(url).split("/").at(-1));
    expect(deleted).toEqual(["s2", "s3", "s4", "s8", "s11"]);
    expect(deleted).not.toContain("s6");
    expect(deleted).not.toContain("s12");
  });

  it("spares every bare-named session when run without the relay's role tokens", async () => {
    const out: string[] = [];
    await runStaleSessions([], { RIG_RUNTIME_URL: "https://rig.test", RIG_RUNTIME_TOKEN: "admin" }, { fetch: fake(), out: (l) => out.push(l), err: () => {} });
    expect(out.map((l) => l.split("\t")[0])).toEqual(["s11"]);
  });

  it("refuses an unknown argument", async () => {
    await expect(runStaleSessions(["--force"], env, { fetch: fake() })).rejects.toThrow(/unknown/);
  });
});
