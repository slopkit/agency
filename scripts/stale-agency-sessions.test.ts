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
  const env = { RIG_RUNTIME_URL: "https://rig.test/", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv;
  const fake = () => vi.fn((url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://rig.test", "");
    if (path === "/v1/tokens") return Promise.resolve(Response.json({ tokens }));
    if (path === "/v1/sessions") return Promise.resolve(Response.json({ sessions }));
    if (init?.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(new Response("no", { status: 404 }));
  });

  it("lists with each tenant and deletes nothing by default", async () => {
    const fetchFn = fake();
    const out: string[] = [];
    await runStaleSessions([], env, { fetch: fetchFn, out: (l) => out.push(l), err: () => {} });
    expect(out).toHaveLength(6);
    expect(out[0]).toContain("jwt:old");
    expect(fetchFn.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("deletes only the stale ones with --delete, never a hosted tenant's", async () => {
    const fetchFn = fake();
    await runStaleSessions(["--delete"], env, { fetch: fetchFn, out: () => {}, err: () => {} });
    const deleted = fetchFn.mock.calls
      .filter(([, init]) => init?.method === "DELETE")
      .map(([url]) => String(url).split("/").at(-1));
    expect(deleted).toEqual(["s2", "s3", "s4", "s5", "s8", "s11"]);
    expect(deleted).not.toContain("s6");
  });

  it("refuses an unknown argument", async () => {
    await expect(runStaleSessions(["--force"], env, { fetch: fake() })).rejects.toThrow(/unknown/);
  });
});
