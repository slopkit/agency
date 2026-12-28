/**
 * Steps for the hosted tenant invite command's flags.
 *
 * The product is a CLI with no URL of its own: `scripts/tenants.ts invite`
 * reads its `--runtime` and `--id` flags before it touches the tenant store.
 * The suite runs the real script from this checkout and checks the refusal a
 * person reads from its stderr; the arguments are validated before any
 * database query, so no Postgres is needed.
 */
import { Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

type InviteState = {
  runtimes: string[];
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function state(ctx: Context): InviteState {
  return ctx.state as unknown as InviteState;
}

function runtimesEnv(names: string[]): string {
  return JSON.stringify(
    names.map((name) => ({
      name,
      label: name,
      url: `https://rig-${name}.example`,
      tokenRef: `bao://platform/runtime/${name}#token`,
    })),
  );
}

Given("the hosted runtimes offer {string}", (ctx: Context, name: string) => {
  const s: InviteState = { runtimes: [name] };
  ctx.state = s as unknown as Record<string, unknown>;
});

When(
  "tenants invite runs for {string} with {string}",
  async (ctx: Context, login: string, flagArgs: string) => {
    const s = state(ctx);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      // The flag checks return before the store is queried; a local dead
      // address keeps a successful parse from reaching a real database.
      FLUE_DATABASE_URL: "postgres://kit:kit@127.0.0.1:1/kit",
      KIT_HOSTED_RUNTIMES: runtimesEnv(s.runtimes),
    };
    delete env.DATABASE_URL;
    delete env.KIT_GITHUB_APP_ID;
    delete env.KIT_GITHUB_APP_SLUG;
    delete env.KIT_GITHUB_APP_KEY_REF;
    delete env.KIT_GITHUB_APP_WEBHOOK_SECRET_REF;

    const result = await new Promise<{
      stdout: string;
      stderr: string;
      code: number | null;
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          path.join(REPO_ROOT, "scripts/tenants.ts"),
          "invite",
          login,
          ...flagArgs.split(" ").filter(Boolean),
        ],
        { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`tenants invite did not exit in 15s: ${stderr}`));
      }, 15_000);
      child.on("error", (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code: number | null) => {
        clearTimeout(timer);
        resolve({ stdout, stderr, code });
      });
    });
    s.stdout = result.stdout;
    s.stderr = result.stderr;
    s.exitCode = result.code;
  },
);

Then(
  "the invite command exits with status {int}",
  (ctx: Context, status: number) => {
    const s = state(ctx);
    assert.equal(
      s.exitCode,
      status,
      `tenants invite must exit ${status}: ${s.stderr}`,
    );
  },
);

Then(
  "the invite error names runtime {string} as not offered",
  (ctx: Context, runtime: string) => {
    const s = state(ctx);
    assert.match(
      s.stderr ?? "",
      new RegExp(
        `tenants: runtime ${runtime.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} is not in KIT_HOSTED_RUNTIMES`,
      ),
      `expected the unknown runtime in stderr: ${s.stderr}`,
    );
  },
);

Then("the invite error asks for the missing --id", (ctx: Context) => {
  const s = state(ctx);
  assert.match(
    s.stderr ?? "",
    /tenants: invite needs --id <github-account-id>/,
    `expected the missing --id message in stderr: ${s.stderr}`,
  );
});
