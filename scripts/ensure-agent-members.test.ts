import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ensureProjectMember,
  memberGrants,
  memberRoles,
  OWNER,
  setApiFetch,
} from "./ensure-agent-members.ts";
import {
  AGENT_IDENTITIES,
  type AgentIdentity,
  identityForRole,
} from "../src/agents/identities.ts";

const OPERATOR = identityForRole("operator")!;
const DEVELOPER = identityForRole("developer")!;
const STEWARD = identityForRole("steward")!;

describe("memberRoles", () => {
  it("adds the MR roles to the current project", () => {
    const roles = memberRoles().map((id) => id.role);
    expect(roles).toContain("developer");
    expect(roles).toContain("scaffolder");
    expect(roles).toContain("documenter");
  });

  it("does not grant the steward project write access", () => {
    const roles = memberRoles().map((id) => id.role);
    expect(roles).not.toContain("steward");
    expect(roles).not.toContain("debugger");
  });

  it("does not grant the operator project write access", () => {
    const roles = memberRoles().map((id) => id.role);
    expect(roles).not.toContain("operator");
    // The operator is group-scoped (M2 owns the Owner grant); every MR role is
    // still present, so this is a filter, not a dropped identity.
    expect(roles).toContain("guardian");
  });
});

describe("memberGrants", () => {
  it("grants the eight MR roles Maintainer and the operator Owner", () => {
    const grants = memberGrants();
    const byRole = Object.fromEntries(
      grants.map((g) => [g.identity.role, g.accessLevel]),
    );
    expect(byRole.developer).toBe(40);
    expect(byRole.scaffolder).toBe(40);
    expect(byRole.guardian).toBe(40);
    expect(byRole.janitor).toBe(40);
    expect(byRole.operator).toBe(OWNER);
    expect(Object.keys(byRole)).toHaveLength(9);
  });

  it("leaves the steward out of the project grants", () => {
    const roles = memberGrants().map((g) => g.identity.role);
    expect(roles).not.toContain("steward");
    expect(roles).not.toContain("debugger");
  });

  it("skips the operator cleanly when its identity is absent", () => {
    const withoutOperator: AgentIdentity[] = AGENT_IDENTITIES
      .filter((id) => id.role !== "operator");
    const grants = memberGrants(withoutOperator);
    expect(grants.map((g) => g.identity.role)).not.toContain("operator");
    expect(grants.every((g) => g.accessLevel === 40)).toBe(true);
  });

  it("does not let a stub list leak other non-MR roles in", () => {
    const grants = memberGrants([DEVELOPER, STEWARD, OPERATOR]);
    expect(grants).toEqual([
      { identity: DEVELOPER, accessLevel: 40 },
      { identity: OPERATOR, accessLevel: OWNER },
    ]);
  });
});

describe("ensureProjectMember", () => {
  type Call = { method: string; url: string };
  let calls: Call[] = [];

  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function stub(handler: (method: string) => Response): void {
    calls = [];
    setApiFetch((async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url: String(url) });
      return handler(method);
    }) as unknown as typeof fetch);
  }

  afterEach(() => {
    setApiFetch((...args) => fetch(...args));
    vi.unstubAllEnvs();
  });

  it("aims at the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    stub(() => json({ access_level: OWNER }));
    vi.stubEnv("CI_API_V4_URL", "https://pipeline.example/api/v4");
    vi.stubEnv("GITLAB_HOST", "session.example");
    await ensureProjectMember(81, "kit-operator", OWNER);
    expect(calls[0]?.url.startsWith("https://pipeline.example/api/v4/"))
      .toBe(true);
    // The environment is read per request, not frozen at import.
    expect(calls.every((c) => !c.url.includes("session.example"))).toBe(true);
  });

  it("writes nothing when the level is already held", async () => {
    stub(() => json({ access_level: OWNER }));
    await ensureProjectMember(81, "kit-operator", OWNER);
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("adds a maintainer that does not hold the level yet", async () => {
    stub((method) =>
      method === "GET"
        ? json({ message: "404 Not found" }, 404)
        : json({ id: 1 }, 201)
    );
    await ensureProjectMember(55, "kit-scaffolder", 40);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  });

  it("skips the Owner write the token may not make when the grant covers it", async () => {
    let reads = 0;
    stub((method) => {
      if (method === "GET") {
        reads += 1;
        // First read unreadable, second proves the inherited Owner grant.
        return reads === 1
          ? json({ message: "403 Forbidden" }, 403)
          : json({ access_level: OWNER });
      }
      return json({ message: "403 Forbidden" }, 403);
    });
    await expect(ensureProjectMember(81, "kit-operator", OWNER))
      .resolves.toBeUndefined();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("still fails when the forbidden Owner write leaves the user short", async () => {
    stub((method) =>
      method === "GET"
        ? json({ access_level: 40 })
        : json({ message: "403 Forbidden" }, 403)
    );
    await expect(ensureProjectMember(81, "kit-operator", OWNER))
      .rejects.toThrow(/add member kit-operator: 403/);
  });
});

describe("the credential a member write carries", () => {
  afterEach(() => {
    setApiFetch((...args) => fetch(...args));
    vi.unstubAllEnvs();
  });

  it("uses the shared rule at call time, not a copy taken at import", async () => {
    const seen: string[] = [];
    setApiFetch((async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seen.push(headers["PRIVATE-TOKEN"] ?? "");
      return new Response(JSON.stringify({ access_level: OWNER }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch);

    vi.stubEnv("GITLAB_TOKEN", "first-token");
    await ensureProjectMember(81, "kit-operator", 1);
    vi.stubEnv("GITLAB_TOKEN", "second-token");
    await ensureProjectMember(81, "kit-operator", 1);

    expect(seen).toEqual(["first-token", "second-token"]);
  });
});
