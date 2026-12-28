/**
 * Steps for the plan link backfill's failure report.
 *
 * The product is a CLI with no URL of its own: `scripts/link-plan-mrs.ts`
 * walks the plan tree and looks each plan's branch up in GitLab. The suite
 * runs the real script from this checkout against a temporary plan tree and a
 * local HTTP server that answers the lookup with the Scenario's failure
 * status, so the failed line a person reads in the job trace comes from the
 * product.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { json, listen, runScript } from "../support.ts";

type BackfillState = {
  servers: Array<{ close: () => Promise<void> }>;
  root?: string;
  gitlabUrl?: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

function state(ctx: Context): BackfillState {
  return ctx.state as unknown as BackfillState;
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<BackfillState>;
  for (const server of current.servers ?? []) await server.close();
  if (current.root) {
    await rm(current.root, { recursive: true, force: true });
  }
});

Given(
  "a plan {string} whose branch lookup is refused with status {int}",
  async (ctx: Context, slug: string, status: number) => {
    const root = await mkdtemp(path.join(tmpdir(), "link-plan-e2e-"));
    const dir = path.join(root, ".slopkit", "plans", "tasks", slug);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "plan.md"),
      "---\ntitle: Demo\nkind: task\n---\nPlan.\n",
      "utf8",
    );
    const gitlab = await listen((_req, res) => {
      json(res, status, { message: "forge down" });
    });
    ctx.state = {
      servers: [gitlab],
      root,
      gitlabUrl: gitlab.url,
    } as unknown as Record<string, unknown>;
  },
);

When("the plan link backfill runs", async (ctx: Context) => {
  const s = state(ctx);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI_PROJECT_DIR: String(s.root),
    CI_PROJECT_ID: "102",
    CI_API_V4_URL: `${String(s.gitlabUrl)}/api/v4`,
    GITLAB_TOKEN: "gitlab-token",
  };
  delete env.GITLAB_HOST;
  delete env.GITLAB_GROUP_ACCESS_TOKEN;

  const result = await runScript({
    script: "scripts/link-plan-mrs.ts",
    args: ["--dry-run"],
    env,
    label: "link-plan-mrs",
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
});

Then(
  "the backfill names the failed lookup without the error class prefix",
  async (ctx: Context) => {
    const s = state(ctx);
    const line = (s.stdout ?? "")
      .split("\n")
      .find((entry) => entry.startsWith("failed "));
    assert.ok(line, `expected a failed lookup line, got:\n${s.stdout}`);
    await ctx.expect(line).toMatchSnapshot("failed lookup line");
    assert.ok(
      line.includes("list MRs for branch plan/demo: "),
      `expected the lookup error after the branch, got: ${line}`,
    );
    assert.ok(
      !line.includes("GitLabRequestError:") && !line.includes("Error: "),
      `the failed line must not carry the error class prefix: ${line}`,
    );
  },
);

Then("the backfill exits with status {int}", (ctx: Context, status: number) => {
  const s = state(ctx);
  assert.equal(
    s.exitCode,
    status,
    `link-plan-mrs must exit ${status}: ${s.stderr}`,
  );
});
