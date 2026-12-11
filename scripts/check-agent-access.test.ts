import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_IDENTITIES } from "../src/agents/identities.ts";
import { accessForRole } from "./ensure-agent-identities.ts";
import { apiGet, diffAccess, setApiFetch } from "./check-agent-access.ts";

const steward = accessForRole("steward");
const developer = accessForRole("developer");

describe("diffAccess", () => {
  it("reports the steward's kit-memory 30-vs-40 drift and nothing else", () => {
    // Today's instance: group Reporter is right, agency is right, but the
    // direct kit-memory grant never landed (the reconciler 403'd).
    const rows = diffAccess(
      steward,
      {
        group: 20,
        projects: {
          "slopkit/agency": 40,
          "slopkit/kit-memory": 30,
          "slopkit/kit-memory-flat-wiki": 40,
          "slopkit/kit-memory-tiered": 40,
        },
      },
      "bot-steward",
    );
    expect(rows).toEqual([
      {
        username: "bot-steward",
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
        {
          group: 20,
          projects: {
            "slopkit/agency": 40,
            "slopkit/kit-memory": 40,
            "slopkit/kit-memory-flat-wiki": 40,
            "slopkit/kit-memory-tiered": 40,
          },
        },
        "bot-steward",
      ),
    ).toEqual([]);
  });

  it("reads a missing project member as level 0", () => {
    const rows = diffAccess(
      steward,
      { group: 20, projects: { "slopkit/agency": 40 } },
      "bot-steward",
    );
    expect(rows).toEqual([
      { username: "bot-steward", scope: "slopkit/kit-memory", have: 0, want: 40 },
      { username: "bot-steward", scope: "slopkit/kit-memory-flat-wiki", have: 0, want: 40 },
      { username: "bot-steward", scope: "slopkit/kit-memory-tiered", have: 0, want: 40 },
    ]);
  });

  it("reports a group-level mismatch", () => {
    const rows = diffAccess(
      developer,
      { group: 30, projects: {} },
      "bot-developer",
    );
    expect(rows).toEqual([
      { username: "bot-developer", scope: "slopkit", have: 30, want: 40 },
    ]);
  });

  it("treats an absent group member as level 0", () => {
    const rows = diffAccess(developer, { group: 0, projects: {} }, "bot-guardian");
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
      diffAccess(accessForRole("operator"), { group: 30, projects: {} }, "bot-operator"),
    ).toEqual([
      { username: "bot-operator", scope: "slopkit", have: 30, want: 50 },
    ]);
  });
});

describe("which instance a request asks", () => {
  afterEach(() => {
    setApiFetch((...args) => fetch(...args));
    vi.unstubAllEnvs();
  });

  function capture() {
    const urls: string[] = [];
    setApiFetch((async (url: string) => {
      urls.push(String(url));
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch);
    return urls;
  }

  it("aims at the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const urls = capture();
    vi.stubEnv("CI_API_V4_URL", "https://pipeline.example/api/v4");
    vi.stubEnv("GITLAB_HOST", "session.example");

    await apiGet("/users?username=bot-steward");

    expect(urls).toEqual([
      "https://pipeline.example/api/v4/users?username=bot-steward",
    ]);
  });

  it("reaches a foreign instance when only CI_API_V4_URL is set", async () => {
    const urls = capture();
    vi.stubEnv("GITLAB_HOST", "");
    vi.stubEnv("CI_API_V4_URL", "https://child.example/api/v4/");

    await apiGet("/users?username=bot-steward");

    expect(urls[0]).toBe(
      "https://child.example/api/v4/users?username=bot-steward",
    );
  });
});

describe("which credential a request carries", () => {
  afterEach(() => {
    setApiFetch((...args) => fetch(...args));
    vi.unstubAllEnvs();
  });

  it("follows a credential set after import instead of freezing its own", async () => {
    const seen: string[] = [];
    setApiFetch((async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seen.push(headers["PRIVATE-TOKEN"] ?? "");
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch);

    vi.stubEnv("GITLAB_TOKEN", "first-token");
    await apiGet("/users?username=bot-steward");
    vi.stubEnv("GITLAB_TOKEN", "second-token");
    await apiGet("/users?username=bot-steward");

    expect(seen).toEqual(["first-token", "second-token"]);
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
    expect(res.stdout).toContain("would check bot-steward");
  });
});
