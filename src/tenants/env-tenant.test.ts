import { describe, expect, it } from "vitest";
import { envForgeConnection, envTenant } from "./env-tenant.ts";
import { secretStoreFromEnv } from "./secrets.ts";
import { tokenProvider } from "./tokens.ts";

describe("envTenant", () => {
  it("spells today's relay variables as one GitLab connection", () => {
    const tenant = envTenant({
      GITLAB_HOST: "gitlab.example",
      RIG_RUNTIME_URL: "https://rig.example/",
    });
    expect(tenant.runtimes).toEqual([
      { name: "default", url: "https://rig.example", tokenRef: "env://RIG_RUNTIME_TOKEN" },
    ]);
    expect(tenant.defaultRuntime).toBe("default");
    const [connection] = tenant.connections;
    expect(connection).toMatchObject({
      forge: "gitlab",
      apiUrl: "https://gitlab.example/api/v4",
      webUrl: "https://gitlab.example",
      identityMode: "machine-users",
      webhookSecretRef: "env://KIT_WEBHOOK_TOKEN",
    });
    expect(connection?.roles?.reviewer).toEqual({
      username: "bot-reviewer",
      tokenRef: "env://KIT_TOKEN_REVIEWER",
    });
  });

  it("has no runtime without RIG_RUNTIME_URL", () => {
    expect(envTenant({}).runtimes).toEqual([]);
    expect(envTenant({}).defaultRuntime).toBeUndefined();
  });

  it("falls back to GITLAB_WEBHOOK_TOKEN only when KIT_WEBHOOK_TOKEN is unset", () => {
    expect(envForgeConnection({ GITLAB_WEBHOOK_TOKEN: "g" }).webhookSecretRef)
      .toBe("env://GITLAB_WEBHOOK_TOKEN");
    expect(envForgeConnection({ GITLAB_WEBHOOK_TOKEN: "g", KIT_WEBHOOK_TOKEN: "k" }).webhookSecretRef)
      .toBe("env://KIT_WEBHOOK_TOKEN");
  });
});

describe("tokenProvider", () => {
  it("reads role, service and webhook tokens through the store", async () => {
    const env = {
      KIT_TOKEN_REVIEWER: "rev",
      GITLAB_GROUP_ACCESS_TOKEN: "grp",
      KIT_WEBHOOK_TOKEN: "hook",
    };
    const tokens = tokenProvider(envForgeConnection(env), secretStoreFromEnv(env));
    expect(await tokens.forRole("reviewer")).toBe("rev");
    expect(await tokens.forRole("planner")).toBeNull();
    expect(await tokens.service()).toBe("grp");
    expect(await tokens.webhookSecret()).toBe("hook");
  });
});
