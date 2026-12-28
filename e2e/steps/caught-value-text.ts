/**
 * Steps for caught-value text.
 *
 * The relay builds a stored connection's environment from this checkout
 * (`src/tenants/connection-env.ts`). For a GitHub connection it asks GitHub
 * whether the org's memory repo exists, and a failed lookup is logged and
 * treated as missing. The Scenario hands the lookup a fetch that throws a
 * plain value instead of an Error, so the log line comes from the product's
 * own catch, and checks the connection still gets no memory group.
 */
import { Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { connectionEnv } from "../../src/tenants/connection-env.ts";
import { resetMemoryRepoCache } from "../../src/tenants/memory-repo.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";

type CaughtState = {
  connection: ForgeConnection;
  refusedWith: string;
  logs: string[];
  env?: NodeJS.ProcessEnv;
};

function state(ctx: Context): CaughtState {
  return ctx.state as unknown as CaughtState;
}

Given(
  "a GitHub connection whose memory repo lookup is refused with {string}",
  (ctx: Context, refusedWith: string) => {
    resetMemoryRepoCache();
    ctx.state = {
      connection: {
        id: "acme-gh",
        tenantId: "acme",
        forge: "github",
        apiUrl: "https://api.github.com",
        webUrl: "https://github.com",
        identityMode: "single",
        shared: { username: "acme[bot]", tokenRef: "bao://acme#app" },
        webhookSecretRef: "bao://acme#ghhook",
        memoryNamespace: "acme",
      },
      refusedWith,
      logs: [],
    } as unknown as Record<string, unknown>;
  },
);

When("the relay builds the connection's environment", async (ctx: Context) => {
  const s = state(ctx);
  const secrets: SecretStore = {
    get: async (ref) => (ref === "bao://acme#ghhook" ? "hook-secret" : "app-token"),
  };
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    s.logs.push(args.map((arg) => String(arg)).join(" "));
  };
  try {
    s.env = await connectionEnv({
      base: { PATH: "/bin" },
      connection: s.connection,
      runtime: null,
      secrets,
      repo: "acme/app",
      fetchFn: (async () => {
        throw s.refusedWith;
      }) as unknown as typeof fetch,
    });
  } finally {
    console.error = originalError;
  }
});

Then(
  "the connection log names the failed memory repo lookup with {string}",
  async (ctx: Context, refusedWith: string) => {
    const s = state(ctx);
    const line = s.logs.find((entry) =>
      entry.startsWith("relay: connection acme-gh: memory repo lookup for acme failed: ")
    );
    assert.ok(
      line,
      `expected a failed memory repo lookup log line, got ${JSON.stringify(s.logs)}`,
    );
    await ctx.expect(line).toMatchSnapshot("failed memory repo lookup log");
    assert.equal(
      line,
      `relay: connection acme-gh: memory repo lookup for acme failed: ${refusedWith}`,
    );
    assert.ok(
      !line.includes("undefined"),
      `a non-Error caught value must not render as undefined: ${line}`,
    );
  },
);

Then("the connection environment carries no memory group", (ctx: Context) => {
  const s = state(ctx);
  assert.ok(s.env, "expected a built connection environment");
  assert.equal(s.env.KIT_MEMORY_GROUP, undefined);
  assert.equal(s.env.KIT_FORGE, "github");
});
