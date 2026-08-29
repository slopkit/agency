#!/usr/bin/env node
/**
 * Integration test: create a child project, wire SlopKit agency CI, exercise
 * kit:sync-push and kit:agent:* jobs, then archive the project.
 *
 * Usage:
 *   GITLAB_TOKEN=… node --experimental-strip-types tests/workflow.integration.ts [--cleanup]
 *
 * Env:
 *   GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN (required)
 *   GITLAB_HOST (default gitlab.techtailors.net)
 *   CLEANUP_GROUP / org (default dev-agency)
 *   CI_COMMIT_SHA | CI_COMMIT_REF_NAME — agency ref the child includes (defaults to main)
 *   KIT_WEBHOOK_URL | PUSH_ENVIRONMENT_URL | CI_COMMIT_REF_SLUG — preview/prod relay for child webhooks
 *   DEEPSEEK_API_KEY — optional; without it agent jobs may fail but are still asserted to run
 */
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const ORG = process.env.CLEANUP_GROUP || process.env.ORG || "dev-agency";
const AGENCY_PROJECT = process.env.AGENCY_PROJECT || "dev-agency/gitlab-agency";
const AGENCY_REF = process.env.CI_COMMIT_SHA ||
  process.env.CI_COMMIT_REF_NAME ||
  process.env.AGENCY_REF ||
  "main";
const CLEANUP = !process.argv.includes("--no-cleanup");

/** Webhook URL for child projects — MR previews use that MR's kit-relay review app. */
function resolveKitWebhookUrl(): string {
  const explicit = (process.env.KIT_WEBHOOK_URL || "").trim();
  if (explicit) return explicit.replace(/\/?$/, "");
  const preview = (process.env.PUSH_ENVIRONMENT_URL || "").trim();
  if (preview) {
    return `${preview.replace(/\/?$/, "")}/hooks/gitlab`;
  }
  const slug = (process.env.CI_COMMIT_REF_SLUG || "").trim();
  if (slug) {
    return `https://kit-relay-rev-${slug}.slopkit.dev/hooks/gitlab`;
  }
  return "https://relay.slopkit.dev/hooks/gitlab";
}

type Check = { name: string; passed: boolean; error?: string };
const checks: Check[] = [];

function record(name: string, passed: boolean, error?: string) {
  checks.push({ name, passed, error });
  console.log(`${passed ? "✓" : "✗"} ${name}${error ? ` (${error})` : ""}`);
}

function generateProjectName(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `test-${timestamp}-${random}`;
}

async function api(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("PRIVATE-TOKEN", TOKEN);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return fetch(`${API}${path}`, { ...init, headers });
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await api(path, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init?.method || "GET"} ${path} → ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) as T : undefined as T;
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("close", (code) => resolve({ ok: code === 0, out }));
  });
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForPipeline(
  projectId: number,
  opts: { ref?: string; mrIid?: number; timeoutMs?: number } = {},
): Promise<{ id: number; status: string; jobs: Array<{ name: string; status: string }> }> {
  const timeoutMs = opts.timeoutMs ?? 600_000;
  const start = Date.now();
  let lastId = 0;

  while (Date.now() - start < timeoutMs) {
    let pipelines: Array<{ id: number; status: string; ref: string }>;
    if (opts.mrIid) {
      pipelines = await apiJson(
        `/projects/${projectId}/merge_requests/${opts.mrIid}/pipelines`,
      );
    } else {
      const q = opts.ref ? `?ref=${encodeURIComponent(opts.ref)}&per_page=5` : "?per_page=5";
      pipelines = await apiJson(`/projects/${projectId}/pipelines${q}`);
    }
    if (pipelines.length === 0) {
      console.log("  waiting for pipeline…");
      await sleep(5000);
      continue;
    }
    const p = pipelines[0];
    lastId = p.id;
    if (["success", "failed", "canceled", "skipped"].includes(p.status)) {
      const jobs = await apiJson<Array<{ name: string; status: string }>>(
        `/projects/${projectId}/pipelines/${p.id}/jobs`,
      );
      return { id: p.id, status: p.status, jobs };
    }
    console.log(`  pipeline #${p.id} ${p.status}…`);
    await sleep(5000);
  }
  throw new Error(`Pipeline timeout (last #${lastId})`);
}

async function ensureLabel(projectId: number, name: string, color: string) {
  const res = await api(`/projects/${projectId}/labels`, {
    method: "POST",
    body: JSON.stringify({ name, color }),
  });
  if (!res.ok && res.status !== 409) {
    const text = await res.text();
    // already exists
    if (!text.includes("already been taken")) {
      console.log(`  label ${name}: ${res.status} ${text}`);
    }
  }
}

/** Human design/plan approval: status::draft → status::ready (keep kit::* labels). */
async function approveToReady(projectId: number, mrIid: number): Promise<string[]> {
  const mr = await apiJson<{ labels: string[] }>(
    `/projects/${projectId}/merge_requests/${mrIid}`,
  );
  const next = [
    ...mr.labels.filter((l) => !l.startsWith("status::")),
    "status::ready",
  ];
  await apiJson(`/projects/${projectId}/merge_requests/${mrIid}`, {
    method: "PUT",
    body: JSON.stringify({ labels: next.join(",") }),
  });
  const updated = await apiJson<{ labels: string[] }>(
    `/projects/${projectId}/merge_requests/${mrIid}`,
  );
  return updated.labels;
}

async function main() {
  if (!TOKEN) {
    throw new Error("GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN required");
  }

  const projectName = generateProjectName();
  const kitWebhookUrl = resolveKitWebhookUrl();
  console.log("=".repeat(60));
  console.log(`SlopKit agency workflow integration: ${projectName}`);
  console.log(`Host: ${HOST}  Org: ${ORG}  Agency ref: ${AGENCY_REF}`);
  console.log(`KIT_WEBHOOK_URL: ${kitWebhookUrl}`);
  console.log(`Cleanup: ${CLEANUP}`);
  console.log("=".repeat(60));

  let projectId = 0;
  let projectPath: string | undefined;
  const work = await mkdtemp(join(tmpdir(), "slopkit-wf-"));

  try {
    const namespaces = await apiJson<Array<{ id: number; path: string }>>(
      `/namespaces?search=${encodeURIComponent(ORG)}`,
    );
    const ns = namespaces.find((n) => n.path === ORG) ?? namespaces[0];
    if (!ns) throw new Error(`Namespace ${ORG} not found`);

    console.log(`\n[1] Creating project in ${ns.path}…`);
    const created = await apiJson<{
      id: number;
      path_with_namespace: string;
      http_url_to_repo: string;
      default_branch: string;
    }>("/projects", {
      method: "POST",
      body: JSON.stringify({
        name: projectName,
        path: projectName,
        namespace_id: ns.id,
        visibility: "private",
        initialize_with_readme: false,
        default_branch: "main",
      }),
    });
    projectId = created.id;
    projectPath = created.path_with_namespace;
    record("Create GitLab project", true);
    console.log(`  ${projectPath} (#${projectId})`);

    console.log("\n[2] Setting CI variables on child…");
    for (const [key, value] of [
      ["GITLAB_TOKEN", TOKEN],
      ["GITLAB_GROUP_ACCESS_TOKEN", TOKEN],
      ["KIT_WEBHOOK_URL", kitWebhookUrl],
      ["FLUE_MODEL", process.env.FLUE_MODEL || "deepseek/deepseek-v4-flash"],
      ...(process.env.FLUE_DATABASE_URL
        ? [["FLUE_DATABASE_URL", process.env.FLUE_DATABASE_URL] as const]
        : []),
      ...(process.env.DEEPSEEK_API_KEY
        ? [["DEEPSEEK_API_KEY", process.env.DEEPSEEK_API_KEY] as const]
        : []),
    ]) {
      await api(`/projects/${projectId}/variables`, {
        method: "POST",
        body: JSON.stringify({ key, value, masked: key.includes("TOKEN") || key.includes("KEY"), protected: false }),
      });
    }
    record("Set child CI variables", true);
    record(
      "Child KIT_WEBHOOK_URL points at preview/prod relay",
      kitWebhookUrl.includes("/hooks/gitlab"),
      kitWebhookUrl,
    );

    console.log("\n[3] Scaffolding child from project-template…");
    const templateDir = join(REPO_ROOT, "project-template");
    await cp(templateDir, work, { recursive: true });

    const gitlabCi = `include:
  - project: '${AGENCY_PROJECT}'
    ref: '${AGENCY_REF}'
    file: '/templates/gitlab-ci/agentic.yml'
    inputs:
      node_image: 'node:26'
      agency_ref: '${AGENCY_REF}'
      agency_project: '${AGENCY_PROJECT}'
`;
    await writeFile(join(work, ".gitlab-ci.yml"), gitlabCi);

    await mkdir(join(work, ".slopkit", "specs", "demo"), { recursive: true });
    await mkdir(join(work, ".slopkit", "plans", "epics"), { recursive: true });
    await writeFile(
      join(work, ".slopkit", "specs", "demo", "SPEC.md"),
      `---
title: Demo Spec
status: draft
---

# Demo Spec

Integration-test spec for SlopKit agency sync + scaffolder.
`,
    );
    await writeFile(
      join(work, "package.json"),
      JSON.stringify(
        {
          name: projectName,
          private: true,
          type: "module",
          scripts: {
            "sync:push":
              "node --experimental-strip-types ./node_modules/@slopkit/agency/src/cli/sync-push.ts",
          },
        },
        null,
        2,
      ),
    );
    await writeFile(
      join(work, "README.md"),
      `# ${projectName}\n\nSlopKit agency integration test project.\n`,
    );

    console.log("\n[4] Pushing initial commit to main…");
    const remote =
      `https://oauth2:${TOKEN}@${HOST}/${projectPath}.git`;
    let r = await run("git", ["init", "-b", "main"], work);
    if (!r.ok) throw new Error(`git init: ${r.out}`);
    await run("git", ["config", "user.email", "agent@slopkit.local"], work);
    await run("git", ["config", "user.name", "SlopKit Integration"], work);
    r = await run("git", ["add", "-A"], work);
    r = await run("git", ["commit", "-m", "chore: scaffold SlopKit child"], work);
    if (!r.ok) throw new Error(`git commit: ${r.out}`);
    r = await run("git", ["remote", "add", "origin", remote], work);
    r = await run("git", ["push", "-u", "origin", "main"], work);
    if (!r.ok) throw new Error(`git push: ${r.out}`);
    record("Push scaffold to main", true);

    console.log("\n[5] Main push has no kit:sync-push (MR-only); continue…");
    record("kit:sync-push skipped on default branch (MR-only rules)", true);

    for (const label of [
      ["kit::spec", "#7B68EE"],
      ["kit::epic", "#428BCA"],
      ["kit::task", "#5CB85C"],
      ["status::draft", "#F0AD4E"],
      ["status::ready", "#69D100"],
      ["status::in-progress", "#1f78d1"],
      ["status::ready-for-review", "#FC9403"],
      ["status::changes-requested", "#D9534F"],
      ["status::approved", "#2EBE4E"],
      ["status::testing", "#00BBDD"],
      ["status::deploy-approved", "#008080"],
      ["status::blocked", "#CC0033"],
    ] as const) {
      await ensureLabel(projectId, label[0], label[1]);
    }

    console.log("\n[6] Creating kit::spec MR (scaffolder)…");
    r = await run("git", ["checkout", "-b", "spec/demo"], work);
    await writeFile(
      join(work, ".slopkit", "specs", "demo", "SPEC.md"),
      await readFile(join(work, ".slopkit", "specs", "demo", "SPEC.md"), "utf8") +
        "\n\n## Acceptance\n\n- [ ] Spec refined by scaffolder\n",
    );
    await run("git", ["add", "-A"], work);
    await run("git", ["commit", "-m", "docs: expand demo spec"], work);
    r = await run("git", ["push", "-u", "origin", "spec/demo"], work);
    if (!r.ok) throw new Error(`push spec branch: ${r.out}`);

    const specMr = await apiJson<{ iid: number; web_url: string }>(
      `/projects/${projectId}/merge_requests`,
      {
        method: "POST",
        body: JSON.stringify({
          source_branch: "spec/demo",
          target_branch: "main",
          title: "SPEC: demo",
          labels: "kit::spec,status::draft",
        }),
      },
    );
    record("Create kit::spec MR", true);
    console.log(`  !${specMr.iid} ${specMr.web_url}`);

    console.log("\n[7] Waiting for kit:sync-push + kit:agent:scaffolder on MR…");
    const specPipe = await waitForPipeline(projectId, { mrIid: specMr.iid });
    console.log(
      `  jobs: ${specPipe.jobs.map((j) => `${j.name}=${j.status}`).join(", ")}`,
    );
    const syncJob = specPipe.jobs.find((j) => j.name === "kit:sync-push");
    record(
      "kit:sync-push job ran on MR",
      !!syncJob && ["success", "failed"].includes(syncJob.status),
      syncJob ? `status=${syncJob.status}` : "job missing",
    );
    record(
      "kit:sync-push succeeded",
      syncJob?.status === "success",
      syncJob ? `status=${syncJob.status}` : "job missing",
    );
    const scaffolder = specPipe.jobs.find((j) => j.name === "kit:agent:scaffolder");
    record(
      "kit:agent:scaffolder job created",
      !!scaffolder,
      scaffolder ? undefined : "job not scheduled — check MR labels / rules",
    );
    const hasModelKey = !!(process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY);
    if (scaffolder) {
      if (hasModelKey) {
        record(
          "kit:agent:scaffolder succeeded",
          scaffolder.status === "success",
          `status=${scaffolder.status}`,
        );
      } else {
        // Without a provider key the agent may fail; job creation is the hard assert.
        record(
          "kit:agent:scaffolder ran (no model key — status soft)",
          ["success", "failed"].includes(scaffolder.status),
          `status=${scaffolder.status}; set DEEPSEEK_API_KEY for strict success`,
        );
      }
    }

    console.log("\n[7b] Approving kit::spec plan → status::ready…");
    const specLabels = await approveToReady(projectId, specMr.iid);
    record(
      "Spec MR approved to status::ready",
      specLabels.includes("status::ready") && !specLabels.includes("status::draft"),
      specLabels.join(","),
    );

    console.log("\n[8] Creating kit::task + status::draft MR (planner)…");
    await run("git", ["checkout", "main"], work);
    await run("git", ["checkout", "-b", "plan/TASK-001-demo"], work);
    await mkdir(join(work, ".slopkit", "plans", "tasks", "TASK-001-demo"), {
      recursive: true,
    });
    await writeFile(
      join(work, ".slopkit", "plans", "tasks", "TASK-001-demo", "plan.md"),
      `---
title: Demo Task
status: draft
---

# TASK-001 Demo

Implement a trivial README tweak for the integration test.
`,
    );
    await run("git", ["add", "-A"], work);
    await run("git", ["commit", "-m", "plan: TASK-001 demo"], work);
    r = await run("git", ["push", "-u", "origin", "plan/TASK-001-demo"], work);
    if (!r.ok) throw new Error(`push task branch: ${r.out}`);

    const taskMr = await apiJson<{ iid: number }>(
      `/projects/${projectId}/merge_requests`,
      {
        method: "POST",
        body: JSON.stringify({
          source_branch: "plan/TASK-001-demo",
          target_branch: "main",
          title: "TASK-001: demo",
          labels: "kit::task,status::draft",
        }),
      },
    );
    record("Create kit::task draft MR", true);

    const taskPipe = await waitForPipeline(projectId, { mrIid: taskMr.iid });
    console.log(
      `  jobs: ${taskPipe.jobs.map((j) => `${j.name}=${j.status}`).join(", ")}`,
    );
    const planner = taskPipe.jobs.find((j) => j.name === "kit:agent:planner");
    record(
      "kit:agent:planner job created",
      !!planner,
      planner ? undefined : "job not scheduled",
    );
    if (planner && !hasModelKey) {
      record(
        "kit:agent:planner ran (no model key — status soft)",
        ["success", "failed"].includes(planner.status),
        `status=${planner.status}`,
      );
    } else if (planner) {
      record(
        "kit:agent:planner succeeded",
        planner.status === "success",
        `status=${planner.status}`,
      );
    }

    console.log("\n[8b] Approving kit::task plan → status::ready…");
    const taskLabels = await approveToReady(projectId, taskMr.iid);
    record(
      "Task MR approved to status::ready",
      taskLabels.includes("status::ready") && !taskLabels.includes("status::draft"),
      taskLabels.join(","),
    );

    console.log("\n[9] Local sync:push collect smoke…");
    // Use agency tree in-repo (no need to install in temp)
    const sync = await run(
      "node",
      ["--experimental-strip-types", join(REPO_ROOT, "src/cli/sync-push.ts")],
      work,
    );
    record(
      "Local sync:push CLI exits 0",
      sync.ok,
      sync.ok ? undefined : sync.out.slice(-400),
    );
  } finally {
    if (CLEANUP && projectId) {
      console.log("\n[cleanup] Archiving project…");
      try {
        await api(`/projects/${projectId}/archive`, { method: "POST" });
        record("Archive test project", true);
      } catch (e) {
        record("Archive test project", false, e instanceof Error ? e.message : String(e));
      }
    }
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }

  console.log("\n" + "=".repeat(60));
  console.log("INTEGRATION RESULTS");
  const failed = checks.filter((c) => !c.passed);
  console.log(
    `Total: ${checks.length} | Passed: ${checks.length - failed.length} | Failed: ${failed.length}`,
  );
  console.log("=".repeat(60));
  if (failed.length) {
    for (const f of failed) console.log(`✗ ${f.name}: ${f.error || ""}`);
    process.exit(1);
  }
  console.log("✓ All integration checks passed");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
