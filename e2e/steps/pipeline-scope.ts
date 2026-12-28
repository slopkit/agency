/**
 * Steps for the default-branch pipeline scope line.
 *
 * The product is a CLI with no URL of its own: `scripts/report-pipeline-scope.ts`
 * reads the CI rules from this checkout's `.gitlab-ci.yml` and compares two
 * commits through GitLab's API. The suite runs the real script against a local
 * HTTP server that answers the compare endpoint, so the line a person reads in
 * the `pipeline-scope` job trace is produced by the product.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { json, listen, REPO_ROOT, runScript } from "../support.ts";

type ScopeState = {
  servers: Array<{ close: () => Promise<void> }>;
  changedPaths: string[];
  compareRequests: string[];
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

const FROM_SHA = "7289f5b7c1d2e3f405162738495a6b7c8d9e0f11";
const TO_SHA = "16644a1b2c3d4e5f60718293a4b5c6d7e8f90123";

function state(ctx: Context): ScopeState {
  return ctx.state as unknown as ScopeState;
}

/** GitLab's repository compare endpoint, answering the Scenario's diff. */
async function gitlabServer(
  s: ScopeState,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname.endsWith("/repository/compare")) {
      s.compareRequests.push(url.pathname + url.search);
      return json(res, 200, {
        diffs: s.changedPaths.map((changed) => ({
          old_path: changed,
          new_path: changed,
        })),
      });
    }
    json(res, 404, { message: "not found" });
  });
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<ScopeState>;
  for (const server of current.servers ?? []) await server.close();
});

Given(
  "a pipeline push changed only {string}",
  async (ctx: Context, changedPath: string) => {
    const s: ScopeState = {
      servers: [],
      changedPaths: [changedPath],
      compareRequests: [],
    };
    ctx.state = s as unknown as Record<string, unknown>;
    const gitlab = await gitlabServer(s);
    s.servers = [gitlab];
    ctx.state.gitlabUrl = gitlab.url;
  },
);

When("the pipeline scope report runs", async (ctx: Context) => {
  const s = state(ctx);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI_API_V4_URL: `${String(ctx.state.gitlabUrl)}/api/v4`,
    GITLAB_TOKEN: "gitlab-token",
    GITLAB_PROJECT_ID: "102",
    CI_COMMIT_SHA: TO_SHA,
    CI_COMMIT_BEFORE_SHA: FROM_SHA,
    CI_DEFAULT_BRANCH: "main",
    CI_PIPELINE_SOURCE: "push",
    CI_PROJECT_DIR: REPO_ROOT,
  };
  delete env.GITLAB_GROUP_ACCESS_TOKEN;
  delete env.GITLAB_HOST;

  const result = await runScript({
    script: "scripts/report-pipeline-scope.ts",
    env,
    label: "report-pipeline-scope",
  });

  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
});

function scopeLine(s: ScopeState): string {
  const lines = (s.stdout ?? "").trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 1, `one scope line expected, got: ${s.stdout}`);
  return lines[0];
}

Then(
  "the report line says integration was expected with {string} code path",
  async (ctx: Context, codePaths: string) => {
    const s = state(ctx);
    assert.equal(s.stderr, "", `stderr should be empty: ${s.stderr}`);
    const line = scopeLine(s);
    await ctx.expect(line).toMatchSnapshot("scope line");
    assert.equal(
      line,
      `scope: source=push from=7289f5b7 to=16644a1b files=${
        s.changedPaths.length
      } code_paths=${codePaths} integration=expected`,
    );
    assert.equal(s.compareRequests.length, 1, "one compare per report");
  },
);

Then(
  "the report line says integration was skipped in {string} file",
  async (ctx: Context, files: string) => {
    const s = state(ctx);
    assert.equal(s.stderr, "", `stderr should be empty: ${s.stderr}`);
    const line = scopeLine(s);
    await ctx.expect(line).toMatchSnapshot("scope line");
    assert.equal(
      line,
      `scope: source=push from=7289f5b7 to=16644a1b files=${files} code_paths=0 integration=skipped (no code_changes path in ${files} ${files === "1" ? "file" : "files"})`,
    );
    assert.equal(s.compareRequests.length, 1, "one compare per report");
  },
);

Then("the job exits with status {int}", (ctx: Context, status: number) => {
  const s = state(ctx);
  assert.equal(
    s.exitCode,
    status,
    `report-pipeline-scope must exit ${status}: ${s.stderr}`,
  );
});
