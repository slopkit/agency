import { describe, expect, it } from "vitest";
import { connectionEnv, connectionHookUrl } from "./connection-env.ts";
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
    const asked: Array<string | undefined> = [];
    const env = await connectionEnv({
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
});
