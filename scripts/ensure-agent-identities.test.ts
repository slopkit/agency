import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentIdentity } from "../src/agents/identities.ts";
import {
  accessForRole,
  ensurePat,
  ensureUser,
  getGroupVar,
  pickToken,
} from "./ensure-agent-identities.ts";

describe("accessForRole", () => {
  it("defaults to group maintainer", () => {
    expect(accessForRole("developer")).toEqual({ group: 40, projects: {} });
  });
  it("gives steward read-all and targeted writes", () => {
    expect(accessForRole("steward")).toEqual({
      group: 20,
      projects: {
        "slopkit/agency": 40,
        "slopkit/kit-memory": 40,
        "slopkit/kit-memory-flat-wiki": 40,
        "slopkit/kit-memory-tiered": 40,
      },
    });
  });
  it("gives the operator group owner and no project entries", () => {
    expect(accessForRole("operator")).toEqual({ group: 50, projects: {} });
  });
  it("leaves guardian on the maintainer default", () => {
    expect(accessForRole("guardian")).toEqual({ group: 40, projects: {} });
  });
});

describe("pickToken", () => {
  it("prefers KIT_ADMIN_TOKEN over the group GITLAB_TOKEN", () => {
    expect(
      pickToken({ KIT_ADMIN_TOKEN: "admin", GITLAB_TOKEN: "group-bot" }),
    ).toEqual({ token: "admin", source: "KIT_ADMIN_TOKEN" });
  });

  it("falls back to GITLAB_TOKEN, then the group access token", () => {
    expect(pickToken({ GITLAB_TOKEN: "group-bot" }).source).toBe("GITLAB_TOKEN");
    expect(pickToken({ GITLAB_GROUP_ACCESS_TOKEN: "bot" }).source).toBe(
      "GITLAB_GROUP_ACCESS_TOKEN",
    );
  });

  it("names KIT_ADMIN_TOKEN when nothing supplied a token", () => {
    expect(pickToken({})).toEqual({ token: "", source: "KIT_ADMIN_TOKEN" });
  });
});

describe("ensurePat fails closed", () => {
  const identity = {
    role: "scaffolder",
    username: "bot-scaffolder",
    name: "Richard (scaffolder)",
    email: "bot-scaffolder@slopkit.dev",
    avatarPath: "",
    avatar: "",
    tokenVar: "KIT_TOKEN_SCAFFOLDER",
    micah: {},
  } as unknown as AgentIdentity;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("aims at the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (async (url: string) => {
      urls.push(String(url));
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch);
    vi.stubEnv("CI_API_V4_URL", "https://pipeline.example/api/v4");
    vi.stubEnv("GITLAB_HOST", "session.example");

    await expect(ensurePat(7, identity)).rejects.toThrow(/is missing/);
    expect(urls[0]?.startsWith("https://pipeline.example/api/v4/")).toBe(true);
    // The environment is read per request, not frozen at import.
    expect(urls.every((u) => !u.includes("session.example"))).toBe(true);
  });

  it("refuses to mint a PAT when the variable is absent and --rotate is off", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(url));
      // A token that cannot read group variables: the variable reads as absent.
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch);

    await expect(ensurePat(7, identity)).rejects.toThrow(
      /KIT_TOKEN_SCAFFOLDER is missing and --rotate was not passed/,
    );
    // Nothing was minted — that is the whole point.
    expect(posts).toEqual([]);
  });

  it("names the group-variable 403 instead of minting when the read is forbidden", async () => {
    const posts: string[] = [];
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(url));
      return new Response("{}", { status: 403 });
    }) as unknown as typeof fetch);

    await expect(ensurePat(7, identity)).rejects.toThrow(
      /get var KIT_TOKEN_SCAFFOLDER: 403 \(token: [A-Z_]+; needs Owner or Maintainer/,
    );
    expect(posts).toEqual([]);
  });

  it("mints the PAT for an identity this run just created", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/api\/v4/, "");
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (init?.method === "GET") return new Response("{}", { status: 404 });
      if (path.includes("/personal_access_tokens")) {
        return new Response(JSON.stringify({ token: "glpat-new" }), {
          status: 201,
        });
      }
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch);

    // A fresh identity has no token by definition, so setting one is not a
    // rotation and must not need --rotate — that is how a role rollout
    // (`bot-janitor`) publishes its KIT_TOKEN_*.
    await ensurePat(7, identity, true);

    expect(calls).toEqual([
      "GET /groups/slopkit/variables/KIT_TOKEN_SCAFFOLDER",
      "POST /users/7/personal_access_tokens",
      "GET /groups/slopkit/variables/KIT_TOKEN_SCAFFOLDER",
      "POST /groups/slopkit/variables",
    ]);
  });

  it.each([
    ["operator", true],
    ["scaffolder", false],
  ])("a refresh writes the %s token with protected=%s", async (role, expected) => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ value: "glpat-old" }), { status: 200 });
    }) as unknown as typeof fetch);

    await ensurePat(7, { ...identity, role } as AgentIdentity);

    expect(bodies).toMatchObject([{ value: "glpat-old", protected: expected }]);
  });
});

describe("ensureUser renames an existing legacy identity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const identity = {
    role: "scaffolder",
    username: "bot-scaffolder",
    name: "Richard (scaffolder)",
    email: "bot-scaffolder@slopkit.dev",
    avatarPath: "",
    avatar: "",
    tokenVar: "KIT_TOKEN_SCAFFOLDER",
    micah: {},
  } as unknown as AgentIdentity;

  it("renames kit-scaffolder in place instead of creating a second account", async () => {
    const calls: string[] = [];
    const puts: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", (async (url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/api\/v4/, "");
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path === "/users?username=bot-scaffolder") {
        return new Response("[]", { status: 200 });
      }
      if (path === "/users?username=kit-scaffolder") {
        return new Response(
          JSON.stringify([
            { id: 9, username: "kit-scaffolder", name: "Richard (scaffolder)" },
          ]),
          { status: 200 },
        );
      }
      if (path === "/users/9") {
        puts.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 200 });
      }
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch);
    vi.stubEnv("CI_API_V4_URL", "https://pipeline.example/api/v4");

    await expect(ensureUser(identity)).resolves.toEqual({
      id: 9,
      created: false,
    });
    expect(calls).toEqual([
      "GET /users?username=bot-scaffolder",
      "GET /users?username=kit-scaffolder",
      "PUT /users/9",
    ]);
    expect(puts).toEqual([
      {
        username: "bot-scaffolder",
        name: "Richard (scaffolder)",
        email: "bot-scaffolder@slopkit.dev",
        skip_reconfirmation: true,
      },
    ]);
  });
});

describe("the credential the bootstrap carries", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("resolves its admin override per request, not once at import", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", (async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seen.push(headers["PRIVATE-TOKEN"] ?? "");
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch);

    vi.stubEnv("KIT_ADMIN_TOKEN", "first-admin");
    await expect(getGroupVar("KIT_TOKEN_DEVELOPER")).resolves.toBeNull();
    vi.stubEnv("KIT_ADMIN_TOKEN", "second-admin");
    await expect(getGroupVar("KIT_TOKEN_DEVELOPER")).resolves.toBeNull();

    // The override keeps its own priority; only when it is read changed.
    expect(seen).toEqual(["first-admin", "second-admin"]);
  });
});
