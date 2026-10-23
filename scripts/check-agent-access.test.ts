import { describe, expect, it } from "vitest";
import { AGENT_IDENTITIES } from "../src/agents/identities.ts";
import { accessForRole } from "./ensure-agent-identities.ts";
import { diffAccess } from "./check-agent-access.ts";

const steward = accessForRole("steward");
const developer = accessForRole("developer");

describe("diffAccess", () => {
  it("reports the steward's kit-memory 30-vs-40 drift and nothing else", () => {
    // Today's instance: group Reporter is right, agency is right, but the
    // direct kit-memory grant never landed (the reconciler 403'd).
    const rows = diffAccess(
      steward,
      { group: 20, projects: { "slopkit/agency": 40, "slopkit/kit-memory": 30 } },
      "kit-steward",
    );
    expect(rows).toEqual([
      {
        username: "kit-steward",
        scope: "slopkit/kit-memory",
        have: 30,
        want: 40,
      },
    ]);
  });

  it("reports nothing for a matching ladder", () => {
    expect(
      diffAccess(
        steward,
        { group: 20, projects: { "slopkit/agency": 40, "slopkit/kit-memory": 40 } },
        "kit-steward",
      ),
    ).toEqual([]);
  });

  it("reads a missing project member as level 0", () => {
    const rows = diffAccess(
      steward,
      { group: 20, projects: { "slopkit/agency": 40 } },
      "kit-steward",
    );
    expect(rows).toEqual([
      {
        username: "kit-steward",
        scope: "slopkit/kit-memory",
        have: 0,
        want: 40,
      },
    ]);
  });

  it("reports a group-level mismatch", () => {
    const rows = diffAccess(
      developer,
      { group: 30, projects: {} },
      "kit-developer",
    );
    expect(rows).toEqual([
      { username: "kit-developer", scope: "slopkit", have: 30, want: 40 },
    ]);
  });

  it("treats an absent group member as level 0", () => {
    const rows = diffAccess(developer, { group: 0, projects: {} }, "kit-guardian");
    expect(rows[0]).toMatchObject({ have: 0, want: 40 });
  });
});

describe("declared ladder used by the check", () => {
  it("covers every identity the reconciler walks, including the operator", () => {
    // The check must diff the same function the reconciler applies. If it
    // dropped the operator (a KitRole in AGENT_IDENTITIES), it would report
    // that identity at level 0 forever — drift that does not exist.
    for (const identity of AGENT_IDENTITIES) {
      const expected = accessForRole(identity.role);
      expect(expected.group).toBeGreaterThan(0);
      expect(
        diffAccess(expected, { group: expected.group, projects: expected.projects }, identity.username),
      ).toEqual([]);
    }
    const operator = AGENT_IDENTITIES.find((i) => i.role === "operator");
    expect(operator).toBeDefined();
    expect(
      diffAccess(accessForRole("operator"), { group: 30, projects: {} }, "kit-operator"),
    ).toEqual([
      { username: "kit-operator", scope: "slopkit", have: 30, want: 50 },
    ]);
  });
});

describe("--dry-run writes nothing and warns about absent variables", () => {
  it("exits 0 without a token and performs no request", async () => {
    const { spawnSync } = await import("node:child_process");
    const res = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "scripts/check-agent-access.ts",
        "--dry-run",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, GITLAB_TOKEN: "", GITLAB_GROUP_ACCESS_TOKEN: "" },
      },
    );
    // No token on a dry run: still a plan, not an error.
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("would check kit-steward");
  });
});
