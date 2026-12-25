import { describe, expect, it, vi } from "vitest";
import { operatorCreateEnv } from "../runtime/operator-env.ts";
import { roleCreateEnv } from "../runtime/role-env.ts";
import { connectionEnv, connectionHookUrl } from "./connection-env.ts";
import { resetMemoryRepoCache } from "./memory-repo.ts";
import { parseStoredToken, TENANT_TOKEN_RENEW_MS, TENANT_TOKEN_TTL_MS } from "./tenant-runtime-token.ts";
import type { SecretStore } from "./secrets.ts";
import type { ForgeConnection } from "./types.ts";

const secrets: SecretStore = {
  get: (ref) => Promise.resolve(({
    "bao://acme#service": "svc",
    "bao://acme#reviewer": "rev",
    "bao://acme#hook": "hook",
    "bao://acme#rig": "rig",
    "bao://acme#trigger": "trig",
  } as Record<string, string>)[ref] ?? null),
};

const perRole: ForgeConnection = {
  id: "acme-gl",
  tenantId: "acme",
  forge: "gitlab",
  apiUrl: "https://gitlab.acme.test/api/v4",
  webUrl: "https://gitlab.acme.test",
  identityMode: "per-role",
  roles: { reviewer: { username: "acme-reviewer", tokenRef: "bao://acme#reviewer" } },
  service: { tokenRef: "bao://acme#service" },
  webhookSecretRef: "bao://acme#hook",
  memoryNamespace: "acme",
};

const base: NodeJS.ProcessEnv = {
  PATH: "/bin",
  FLUE_DATABASE_URL: "postgres://relay",
  KIT_WEBHOOK_URL: "https://relay.test/hooks/gitlab",
  GITLAB_TOKEN: "slopkit-token",
  KIT_TOKEN_REVIEWER: "slopkit-reviewer",
  KIT_TOKEN_PLANNER: "slopkit-planner",
  ANTHROPIC_API_KEY: "slopkit-model-key",
  KIT_MEMORY_GROUP: "slopkit",
  RIG_RUNTIME_URL: "https://rig.slopkit.test",
  RIG_RUNTIME_TOKEN: "slopkit-rig",
  SMARTASS_TOKEN: "slopkit-ask",
};

describe("connectionHookUrl", () => {
  it("puts the connection id after the configured hook path", () => {
    expect(connectionHookUrl(base, perRole)).toBe("https://relay.test/hooks/gitlab/acme-gl");
    expect(connectionHookUrl({ RELAY_PUBLIC_ORIGIN: "https://r.test/" }, perRole))
      .toBe("https://r.test/hooks/gitlab/acme-gl");
    expect(connectionHookUrl({}, perRole)).toBe("");
  });
});

describe("connectionEnv", () => {
  it("carries the connection's host, tokens, memory and runtime, and nothing of the relay's tenant", async () => {
    const env = await connectionEnv({
      base,
      connection: perRole,
      runtime: { name: "default", url: "https://rig.acme.test", tokenRef: "bao://acme#rig", triggerTokenRef: "bao://acme#trigger" },
      secrets,
    });
    expect(env).toEqual({
      PATH: "/bin",
      FLUE_DATABASE_URL: "postgres://relay",
      GITLAB_HOST: "gitlab.acme.test",
      KIT_IDENTITY_MODE: "per-role",
      GITLAB_TOKEN: "svc",
      GITLAB_GROUP_ACCESS_TOKEN: "svc",
      KIT_TOKEN_REVIEWER: "rev",
      KIT_WEBHOOK_TOKEN: "hook",
      KIT_WEBHOOK_URL: "https://relay.test/hooks/gitlab/acme-gl",
      KIT_MEMORY_GROUP: "acme",
      RIG_RUNTIME_URL: "https://rig.acme.test",
      RIG_RUNTIME_TOKEN: "rig",
      GITLAB_WEBHOOK_TOKEN: "trig",
    });
  });

  it("has no runtime when the tenant registered none", async () => {
    const env = await connectionEnv({ base, connection: perRole, runtime: null, secrets });
    expect(env.RIG_RUNTIME_URL).toBeUndefined();
    expect(env.RIG_RUNTIME_TOKEN).toBeUndefined();
  });

  it("gives every role the shared token in single mode", async () => {
    const env = await connectionEnv({
      base,
      connection: { ...perRole, identityMode: "single", roles: undefined, service: undefined, shared: { username: "acme-bot", tokenRef: "bao://acme#service" } },
      runtime: null,
      secrets,
    });
    expect(env.KIT_TOKEN_REVIEWER).toBe("svc");
    expect(env.KIT_TOKEN_PLANNER).toBe("svc");
    expect(env.GITLAB_TOKEN).toBe("svc");
  });

  it("names GitHub, its URLs and the repo's tokens on a GitHub connection", async () => {
    resetMemoryRepoCache();
    const asked: Array<string | undefined> = [];
    const env = await connectionEnv({
      fetchFn: (() => Promise.resolve(new Response("{}", { status: 404 }))) as typeof fetch,
      base,
      connection: {
        ...perRole,
        forge: "github",
        apiUrl: "https://api.github.com/",
        webUrl: "https://github.com",
      },
      runtime: null,
      secrets,
      repo: "acme/app",
      tokens: {
        connection: perRole,
        forRole: (role, repo) => {
          asked.push(repo);
          return Promise.resolve(`${role}@${repo}`);
        },
        service: (repo) => Promise.resolve(`svc@${repo}`),
        webhookSecret: () => Promise.resolve("hook"),
      },
    });
    expect(env).toMatchObject({
      KIT_FORGE: "github",
      GITHUB_API_URL: "https://api.github.com",
      KIT_FORGE_WEB_URL: "https://github.com",
      GITLAB_TOKEN: "svc@acme/app",
      KIT_TOKEN_REVIEWER: "reviewer@acme/app",
      KIT_WEBHOOK_TOKEN: "hook",
    });
    expect(asked).toEqual(["acme/app"]);
    expect(env.GITLAB_HOST).toBeUndefined();
    expect(env.GITLAB_GROUP_ACCESS_TOKEN).toBeUndefined();
    expect(env.KIT_MEMORY_GROUP).toBeUndefined();
  });

  it("names the GitHub memory org once its agency-memory repo exists", async () => {
    resetMemoryRepoCache();
    const seen: string[] = [];
    const fetchFn = ((url: string) => {
      seen.push(String(url));
      return Promise.resolve(Response.json({
        id: 1,
        full_name: "acme/agency-memory",
        clone_url: "https://github.com/acme/agency-memory.git",
        default_branch: "main",
      }));
    }) as typeof fetch;
    const env = await connectionEnv({
      base,
      connection: {
        ...perRole,
        forge: "github",
        apiUrl: "https://api.github.com/",
        webUrl: "https://github.com",
        memoryNamespace: undefined,
      },
      runtime: null,
      secrets,
      repo: "acme/app",
      fetchFn,
      tokens: {
        connection: perRole,
        forRole: (role, repo) => Promise.resolve(`${role}@${repo}`),
        service: (repo) => Promise.resolve(`svc@${repo}`),
        webhookSecret: () => Promise.resolve("hook"),
      },
    });
    expect(seen).toEqual(["https://api.github.com/repos/acme/agency-memory"]);
    expect(env.KIT_MEMORY_GROUP).toBe("acme");
    // The session it creates forwards the org with the forge.
    expect(roleCreateEnv({ role: "reviewer", token: "t", env, emptyAnswer: "omit-env" }))
      .toMatchObject({ KIT_MEMORY_GROUP: "acme", KIT_FORGE: "github" });
  });

  describe("on the hosted relay's shared runtime", () => {
    const shared = {
      name: "shared",
      url: "https://rig.slopkit.test",
      tokenRef: "bao://platform/runtime/shared#token",
      triggerTokenRef: "bao://acme#trigger",
    };
    const writable = () => {
      const values: Record<string, string> = {
        "bao://acme#service": "svc",
        "bao://acme#reviewer": "rev",
        "bao://acme#hook": "hook",
        "bao://acme#trigger": "trig",
        "bao://platform/runtime/shared#token": "platform-admin",
      };
      const store: SecretStore = {
        get: (ref) => Promise.resolve(values[ref] ?? null),
        put: (ref, value) => {
          values[ref] = value;
          return Promise.resolve();
        },
      };
      return { values, store };
    };
    const minting = () => {
      let n = 0;
      return vi.fn((_url: string | URL | Request, init?: RequestInit) => {
        n += 1;
        const body = JSON.parse(String(init?.body)) as { manages?: string[] };
        const token = body.manages ? `manage-${n}` : `session-${n}`;
        return Promise.resolve(new Response(JSON.stringify({ id: `t${n}`, token }), { status: 201 }));
      });
    };

    it("gives the handler its tenant's tokens, never the runtime's administrative one", async () => {
      const { values, store } = writable();
      const fetchFn = minting();
      const env = await connectionEnv({
        base: { ...base, KIT_HOSTED: "1" },
        connection: perRole,
        runtime: shared,
        secrets: store,
        fetchFn,
      });
      expect(Object.values(env)).not.toContain("platform-admin");
      expect(env).toMatchObject({
        RIG_RUNTIME_URL: "https://rig.slopkit.test",
        RIG_TOKEN_REVIEWER: "session-1",
        RIG_TOKEN_OPERATOR: "session-1",
        RIG_RUNTIME_TOKEN: "manage-2",
        KIT_RUNTIME_CONTROL_TOKEN: "manage-2",
        KIT_RUNTIME_TENANT_LABEL: "hosted/acme",
        GITLAB_WEBHOOK_TOKEN: "trig",
      });
      const bodies = fetchFn.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies[0]).toMatchObject({ label: "hosted/acme", scopes: ["session:create", "acp"] });
      expect(bodies[1]).toMatchObject({ scopes: [], manages: ["label:hosted/acme"] });
      for (const [, init] of fetchFn.mock.calls) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer platform-admin");
      }
      expect(parseStoredToken(values["bao://tenant/acme/runtime/shared/session#token"] ?? null))
        .toMatchObject({ token: "session-1", id: "t1" });
      expect(parseStoredToken(values["bao://tenant/acme/runtime/shared/manage#token"] ?? null))
        .toMatchObject({ token: "manage-2", id: "t2" });

      // The next handler build reads them back: the tenant's sessions stay its own.
      const again = minting();
      const next = await connectionEnv({
        base: { ...base, KIT_HOSTED: "1" },
        connection: perRole,
        runtime: shared,
        secrets: store,
        fetchFn: again,
      });
      expect(again).not.toHaveBeenCalled();
      expect(next.RIG_TOKEN_REVIEWER).toBe("session-1");
    });

    it("renews a token near its expiry by replacing it, and keeps a fresh one", async () => {
      const { values, store } = writable();
      const now = 1_000_000;
      values["bao://tenant/acme/runtime/shared/session#token"] = JSON.stringify({
        token: "old-session", id: "o1", expiresAt: now + TENANT_TOKEN_RENEW_MS - 1,
      });
      values["bao://tenant/acme/runtime/shared/manage#token"] = "bare-manage";
      const fetchFn = minting();
      const { tenantRuntimeTokens } = await import("./tenant-runtime-token.ts");
      const got = await tenantRuntimeTokens({ tenantId: "acme", runtime: shared, secrets: store, fetchFn, now: () => now });
      expect(got).toMatchObject({ session: "session-1", manage: "manage-2" });
      const bodies = fetchFn.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies[0]).toMatchObject({ replaces: "old-session", ttlMs: TENANT_TOKEN_TTL_MS });
      expect(bodies[1]).toMatchObject({ replaces: "bare-manage", manages: ["label:hosted/acme"] });
      const again = minting();
      await tenantRuntimeTokens({ tenantId: "acme", runtime: shared, secrets: store, fetchFn: again, now: () => now });
      expect(again).not.toHaveBeenCalled();
    });

    it("namespaces the tenant's session names", async () => {
      const { store } = writable();
      const env = await connectionEnv({
        base: { ...base, KIT_HOSTED: "1" },
        connection: perRole,
        runtime: shared,
        secrets: store,
        fetchFn: minting(),
      });
      expect(env.KIT_SESSION_NAMESPACE).toBe("acme");
    });

    it("still gives every role session and the operator its forge token", async () => {
      const { store } = writable();
      const env = await connectionEnv({
        base: { ...base, KIT_HOSTED: "1" },
        connection: perRole,
        runtime: shared,
        secrets: store,
        fetchFn: minting(),
      });
      // The tenant's session token was minted with an empty bag.
      expect(
        roleCreateEnv({ role: "reviewer", token: env.KIT_TOKEN_REVIEWER, env, emptyAnswer: "omit-env" }),
      ).toMatchObject({ GITLAB_TOKEN: "rev" });
      expect(operatorCreateEnv({ ...env, KIT_TOKEN_OPERATOR: "op-pat" })).toMatchObject({
        GITLAB_TOKEN: "op-pat",
      });
    });

    it("leaves the handler without a runtime token when none can be minted", async () => {
      const { store } = writable();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const env = await connectionEnv({
        base: { ...base, KIT_HOSTED: "1" },
        connection: perRole,
        runtime: shared,
        secrets: store,
        fetchFn: vi.fn(() => Promise.resolve(new Response("{}", { status: 403 }))),
      });
      expect(env.RIG_RUNTIME_TOKEN).toBeUndefined();
      expect(env.RIG_TOKEN_REVIEWER).toBeUndefined();
      expect(Object.values(env)).not.toContain("platform-admin");
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });

    it("keeps a tenant's own runtime token: that runtime is the tenant's", async () => {
      const { store } = writable();
      const env = await connectionEnv({
        base: { ...base, KIT_HOSTED: "1" },
        connection: perRole,
        runtime: { name: "own", url: "https://rig.acme.test", tokenRef: "bao://acme#service" },
        secrets: store,
      });
      expect(env.RIG_RUNTIME_TOKEN).toBe("svc");
      expect(env.RIG_TOKEN_REVIEWER).toBeUndefined();
    });
  });
});
