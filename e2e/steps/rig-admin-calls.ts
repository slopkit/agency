/**
 * Steps for the Rig supervisor's admin API as the ops scripts speak to it.
 *
 * The product is a CLI with no URL of its own: the suite runs the real
 * `scripts/rig-child-tokens.ts` and `scripts/stale-agency-sessions.ts` from
 * this checkout against a local HTTP server that speaks the Rig admin
 * contract and records every request, so the output and failure lines a
 * person reads come from the product, not a copy.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { jobEnv, json, listen, noContent, readBody, runScript } from "../support.ts";

type RigBodies = {
  mint?: unknown;
  secret?: unknown;
};

type RigAdminState = {
  servers: Array<{ close: () => Promise<void> }>;
  requests?: Array<{ method: string; path: string; auth: string | null }>;
  bodies?: RigBodies;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

function state(ctx: Context): RigAdminState {
  return ctx.state.rigAdmin as RigAdminState;
}

function record(s: RigAdminState, req: { method?: string; url?: string }, headers: Record<string, unknown>) {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const auth = String(headers["authorization"] ?? "");
  s.requests?.push({ method: req.method ?? "GET", path, auth });
  return path;
}

After(async (ctx: Context) => {
  const current = ctx.state.rigAdmin as Partial<RigAdminState> | undefined;
  for (const server of current?.servers ?? []) await server.close();
});

Given(
  "a Rig admin runtime that mints tokens and accepts secret writes",
  async (ctx: Context) => {
    const s: RigAdminState = { servers: [], requests: [], bodies: {} };
    ctx.state.rigAdmin = s;
    const runtime = await listen(async (req, res, request) => {
      const path = record(s, req, request.headers);
      if (request.method === "GET" && path === "/v1/tokens") {
        json(res, 200, { tokens: [] });
        return;
      }
      if (request.method === "POST" && path === "/v1/tokens") {
        s.bodies!.mint = await readBody(req);
        json(res, 201, { id: "j1", token: "rig.child.token" });
        return;
      }
      if (request.method === "PUT" && path === "/v1/tokens/j1/secrets/GITLAB_TOKEN") {
        s.bodies!.secret = await readBody(req);
        noContent(res);
        return;
      }
      json(res, 404, { error: `no fake runtime route for ${request.method} ${path}` });
    });
    s.servers = [runtime];
    ctx.state.runtimeUrl = runtime.url;
  },
);

Given(
  "a Rig admin runtime that refuses token listing with status {int}",
  async (ctx: Context, status: number) => {
    const s: RigAdminState = { servers: [], requests: [] };
    ctx.state.rigAdmin = s;
    const runtime = await listen(async (_req, res, request) => {
      record(s, _req, request.headers);
      json(res, status, { error: "runtime unavailable" });
    });
    s.servers = [runtime];
    ctx.state.runtimeUrl = runtime.url;
  },
);

Given(
  "a Rig admin runtime that refuses token minting with status {int}",
  async (ctx: Context, status: number) => {
    const s: RigAdminState = { servers: [], requests: [] };
    ctx.state.rigAdmin = s;
    const runtime = await listen(async (req, res, request) => {
      const path = record(s, req, request.headers);
      if (request.method === "GET" && path === "/v1/tokens") {
        json(res, 200, { tokens: [] });
        return;
      }
      await readBody(req);
      json(res, status, { error: "manages not allowed" });
    });
    s.servers = [runtime];
    ctx.state.runtimeUrl = runtime.url;
  },
);

Given(
  "a Rig admin runtime with one stale Agency session and one live role session",
  async (ctx: Context) => {
    const s: RigAdminState = { servers: [], requests: [], bodies: {} };
    ctx.state.rigAdmin = s;
    const runtime = await listen(async (req, res, request) => {
      const path = record(s, req, request.headers);
      if (request.method === "GET" && path === "/v1/tokens") {
        json(res, 200, {
          tokens: [
            { id: "root", label: "agency" },
            { id: "child-r", label: "agency/reviewer", parent: "root" },
          ],
        });
        return;
      }
      if (request.method === "GET" && path === "/v1/sessions") {
        json(res, 200, {
          sessions: [
            { id: "s1", name: "agency-developer-old", status: "running", tokenJti: "gone" },
            { id: "s2", name: "agency-reviewer-live", status: "running", tokenJti: "child-r" },
          ],
        });
        return;
      }
      if (request.method === "GET" && path === "/v1/sessions/by-name/agency-developer-old") {
        json(res, 403, { error: "forbidden" });
        return;
      }
      if (request.method === "GET" && path === "/v1/sessions/by-name/agency-reviewer-live") {
        json(res, 200, { id: "s2" });
        return;
      }
      if (request.method === "DELETE") {
        noContent(res);
        return;
      }
      json(res, 404, { error: `no fake runtime route for ${request.method} ${path}` });
    });
    s.servers = [runtime];
    ctx.state.runtimeUrl = runtime.url;
  },
);

async function runMint(ctx: Context): Promise<void> {
  const s = state(ctx);
  const env = jobEnv(
    {
      RIG_RUNTIME_URL: String(ctx.state.runtimeUrl),
      RIG_AGENCY_TOKEN: "root-token",
      KIT_TOKEN_DEVELOPER: "pat-developer",
    },
    { drop: ["KIT_FORGE"] },
  );
  const result = await runScript({
    script: "scripts/rig-child-tokens.ts",
    args: ["mint", "developer"],
    env,
    label: "rig-child-tokens",
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
}

When("rig-child-tokens mints the developer child token", runMint);

When("rig-child-tokens reports the token status", async (ctx: Context) => {
  const s = state(ctx);
  const env = jobEnv(
    {
      RIG_RUNTIME_URL: String(ctx.state.runtimeUrl),
      RIG_AGENCY_TOKEN: "root-token",
    },
    { drop: ["KIT_FORGE"] },
  );
  const result = await runScript({
    script: "scripts/rig-child-tokens.ts",
    args: ["status", "developer"],
    env,
    label: "rig-child-tokens",
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
});

When("stale-agency-sessions runs with delete", async (ctx: Context) => {
  const s = state(ctx);
  const env = jobEnv({
    RIG_RUNTIME_URL: String(ctx.state.runtimeUrl),
    RIG_RUNTIME_TOKEN: "admin-token",
    RIG_TOKEN_DEVELOPER: "developer-token",
    RIG_TOKEN_REVIEWER: "reviewer-token",
  });
  const result = await runScript({
    script: "scripts/stale-agency-sessions.ts",
    args: ["--delete"],
    env,
    label: "stale-agency-sessions",
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
});

Then(
  "the runtime received the mint as the root token and the PAT written into the minted token's bag",
  async (ctx: Context) => {
    const s = state(ctx);
    assert.equal(s.exitCode, 0, `mint exit code (stderr: ${s.stderr})`);
    const calls = s.requests ?? [];
    const mint = calls.find((c) => c.method === "POST" && c.path === "/v1/tokens");
    assert.ok(mint, "expected a POST /v1/tokens");
    assert.equal(mint.auth, "Bearer root-token");
    assert.deepEqual(s.bodies?.mint, {
      label: "agency/developer",
      scopes: ["session:create", "acp"],
      agents: ["agency-developer"],
      copyBag: false,
    });
    const secret = calls.find((c) => c.method === "PUT");
    assert.ok(secret, "expected a secret write");
    assert.equal(secret.path, "/v1/tokens/j1/secrets/GITLAB_TOKEN");
    assert.equal(secret.auth, "Bearer root-token");
    assert.deepEqual(s.bodies?.secret, { value: "pat-developer" });
  },
);

Then("the mint output carries the minted developer token", async (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.stdout, "RIG_TOKEN_DEVELOPER=rig.child.token\n");
  assert.match(s.stderr ?? "", /minted agency\/developer j1 bag=GITLAB_TOKEN/);
});

Then(
  "the command exits with status {int} naming the refused request in its error output",
  async (ctx: Context, status: number) => {
    const s = state(ctx);
    assert.equal(s.exitCode, status, `exit code (stderr: ${s.stderr})`);
    assert.match(s.stderr ?? "", /GET \/v1\/tokens: 503 \{"error":"runtime unavailable"\}/);
  },
);

Then("the refused request's error line is recorded", async (ctx: Context) => {
  const s = state(ctx);
  const line = (s.stderr ?? "").trim();
  await ctx.expect(line).toMatchSnapshot("refused request line");
});

Then(
  "the command exits with status {int} naming the refused mint in its error output",
  async (ctx: Context, status: number) => {
    const s = state(ctx);
    assert.equal(s.exitCode, status, `exit code (stderr: ${s.stderr})`);
    assert.match(s.stderr ?? "", /mint agency\/developer: 403/);
  },
);

Then("the refused mint's error line is recorded", async (ctx: Context) => {
  const s = state(ctx);
  const line = (s.stderr ?? "").trim();
  await ctx.expect(line).toMatchSnapshot("refused mint line");
});

Then(
  "the stale session is deleted as the admin and the live session is kept",
  async (ctx: Context) => {
    const s = state(ctx);
    assert.equal(s.exitCode, 0, `exit code (stderr: ${s.stderr})`);
    const calls = s.requests ?? [];
    const deletes = calls.filter((c) => c.method === "DELETE");
    assert.deepEqual(
      deletes.map((c) => `${c.path} ${c.auth}`),
      ["/v1/sessions/s1 Bearer admin-token"],
    );
  },
);

Then("the stale session is listed and reported deleted", async (ctx: Context) => {
  const s = state(ctx);
  const out = s.stdout ?? "";
  assert.match(out, /^s1\tagency-developer-old\trunning\t/m);
  assert.match(out, /RIG_TOKEN_DEVELOPER gets 403 for this name/);
  assert.doesNotMatch(out, /s2\tagency-reviewer-live/);
  assert.match(s.stderr ?? "", /deleted s1 agency-developer-old/);
});

Then("the stale session's listing line is recorded", async (ctx: Context) => {
  const s = state(ctx);
  const line = (s.stdout ?? "").split("\n").find((l) => l.startsWith("s1\t"));
  assert.ok(line, `expected a stale session line, got:\n${s.stdout}`);
  await ctx.expect(line).toMatchSnapshot("stale session line");
});
