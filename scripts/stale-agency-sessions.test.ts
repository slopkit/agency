import { describe, expect, it, vi } from "vitest";
import { agencyTokenIds, runStaleSessions, staleSessions } from "./stale-agency-sessions.ts";

const tokens = [
  { id: "root", label: "agency" },
  { id: "dev", label: "agency/developer" },
  { id: "old", label: "agency/reviewer", revoked: true },
  { id: "other", label: "acme" },
];
const sessions = [
  { id: "s1", name: "agency-1-2-developer", tokenJti: "dev" },
  { id: "s2", name: "agency-1-2-reviewer", tokenJti: "old" },
  { id: "s3", name: "agency-operator-1-2" },
  { id: "s4", name: "agency-1-3-tester", triggerKey: "agency-tester:gitlab-agency:x" },
  { id: "s5", name: "agency-1-4-planner", tokenJti: "other" },
  { id: "s6", name: "gawk-1", tokenJti: undefined },
];

describe("staleSessions", () => {
  it("keeps what a live Agency token created and lists every other agency- session", () => {
    expect(staleSessions(sessions, agencyTokenIds(tokens)).map((s) => s.id))
      .toEqual(["s2", "s3", "s4", "s5"]);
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

  it("lists and deletes nothing by default", async () => {
    const fetchFn = fake();
    const out: string[] = [];
    await runStaleSessions([], env, { fetch: fetchFn, out: (l) => out.push(l), err: () => {} });
    expect(out).toHaveLength(4);
    expect(fetchFn.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("deletes the stale ones with --delete", async () => {
    const fetchFn = fake();
    await runStaleSessions(["--delete"], env, { fetch: fetchFn, out: () => {}, err: () => {} });
    const deleted = fetchFn.mock.calls
      .filter(([, init]) => init?.method === "DELETE")
      .map(([url]) => String(url).split("/").at(-1));
    expect(deleted).toEqual(["s2", "s3", "s4", "s5"]);
  });

  it("refuses an unknown argument", async () => {
    await expect(runStaleSessions(["--force"], env, { fetch: fake() })).rejects.toThrow(/unknown/);
  });
});
