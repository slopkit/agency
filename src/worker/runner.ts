import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { flueConversationId } from "../agent-ci/conversation-id.ts";
import type { PreflightDecision } from "../agent-ci/preflight.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import type { Job } from "../queue/jobs.ts";
import { consumeColdStartHint } from "../sandbox/cold-start.ts";
import { generateDevenvYaml } from "../sandbox/devenv-gen.ts";
import { ensureRepo, type EnsureRepoOptions } from "../sandbox/git.ts";
import {
  ensureSandboxLayout,
  wipeMrSandboxes,
} from "../sandbox/lifecycle.ts";
import { sandboxLayout, sandboxRoot } from "../sandbox/paths.ts";
import type { RunFlueOpts } from "./flue.ts";
import { messageForSplitJob } from "./split-message.ts";
import {
  createWarmEnv,
  sandboxWarmKey,
  sleepSandbox,
  wakeSandbox,
  type WarmEnv,
} from "./warm.ts";

export { createWarmEnv, sandboxWarmKey, sleepSandbox, wakeSandbox };
export type { WarmEnv };
export { buildSplitModeMessage, messageForSplitJob } from "./split-message.ts";

/** Explains a prior PVC wipe on MR reopen / cold wake. */
export const COLD_START_MESSAGE_PREFIX =
  "Note: this agent sandbox was wiped (MR closed or merged earlier). " +
  "Disk state was reset; Flue conversation history in Postgres may still exist. " +
  "Re-read the plan and repo before continuing.\n\n";

export type RunClaimedJobDeps = {
  agencyRoot: string;
  /** Override PVC root (tests / KIT_AGENT_SANDBOX_ROOT). */
  sandboxBase?: string;
  /** When set, clone/fetch into sandbox `repo/`. */
  clone?: EnsureRepoOptions;
  /** Include child-project devenv import when present (default true). */
  includeProjectDevenv?: boolean;
  warm: WarmEnv;
  completeJob: (id: string) => Promise<void>;
  failJob: (id: string, error: string) => Promise<void>;
  preflight: (job: Job) => Promise<PreflightDecision>;
  runFlue: (opts: RunFlueOpts) => Promise<number>;
  wipeMrSandboxes?: typeof wipeMrSandboxes;
  ensureSandboxLayout?: typeof ensureSandboxLayout;
  ensureRepo?: typeof ensureRepo;
  consumeColdStartHint?: typeof consumeColdStartHint;
  generateDevenvYaml?: typeof generateDevenvYaml;
  /** Test hook: observe devenv yaml writes. */
  onDevenvYamlWritten?: (path: string) => void;
  /** Env passed to Flue (role token, etc.). */
  flueEnv?: NodeJS.ProcessEnv;
};

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function detectProjectDevenv(repoDir: string): Promise<boolean> {
  return (
    (await pathExists(join(repoDir, "devenv.yaml"))) ||
    (await pathExists(join(repoDir, "devenv.nix")))
  );
}

async function ensureDevenvYamlIfNeeded(opts: {
  sandboxDir: string;
  agencyRoot: string;
  role: AgentRole;
  includeProject: boolean;
  projectHasDevenv: boolean;
  forceWrite: boolean;
  generate: typeof generateDevenvYaml;
  onWritten?: (path: string) => void;
}): Promise<boolean> {
  const yamlPath = join(opts.sandboxDir, "devenv.yaml");
  const exists = await pathExists(yamlPath);
  if (exists && !opts.forceWrite) return false;
  const content = opts.generate({
    agencyRoot: opts.agencyRoot,
    role: opts.role,
    projectHasDevenv: opts.projectHasDevenv,
    includeProject: opts.includeProject,
  });
  await writeFile(yamlPath, content, "utf8");
  opts.onWritten?.(yamlPath);
  return true;
}

/**
 * Run one claimed queue job: wipe, or preflight → wake sandbox → Flue.
 */
export async function runClaimedJob(
  job: Job,
  deps: RunClaimedJobDeps,
): Promise<void> {
  const wipe = deps.wipeMrSandboxes ?? wipeMrSandboxes;
  const ensureLayout = deps.ensureSandboxLayout ?? ensureSandboxLayout;
  const ensureGit = deps.ensureRepo ?? ensureRepo;
  const consumeHint = deps.consumeColdStartHint ?? consumeColdStartHint;
  const genYaml = deps.generateDevenvYaml ?? generateDevenvYaml;

  if (job.mode === "wipe") {
    await wipe(job.projectId, job.mrIid, deps.sandboxBase);
    deps.warm.clearMr(job.projectId, job.mrIid);
    await deps.completeJob(job.id);
    return;
  }

  try {
    const decision = await deps.preflight(job);
    if (decision.skip) {
      await deps.completeJob(job.id);
      return;
    }

    const sandboxDir = sandboxRoot(
      job.projectId,
      job.mrIid,
      job.role,
      deps.sandboxBase,
    );
    await ensureLayout(sandboxDir);

    if (deps.clone) {
      await ensureGit(sandboxDir, deps.clone);
    }

    const key = sandboxWarmKey(job.projectId, job.mrIid, job.role);
    const wakeResult = wakeSandbox(deps.warm, key);
    const { repo } = sandboxLayout(sandboxDir);
    const projectHasDevenv = await detectProjectDevenv(repo);
    const includeProject = deps.includeProjectDevenv ?? true;

    // Warm acceptance: skip devenv regen when process already up.
    // Still write yaml if missing (broken warm state).
    const yamlMissing = !(await pathExists(join(sandboxDir, "devenv.yaml")));
    if (wakeResult === "woke" || yamlMissing) {
      await ensureDevenvYamlIfNeeded({
        sandboxDir,
        agencyRoot: deps.agencyRoot,
        role: job.role as AgentRole,
        includeProject,
        projectHasDevenv,
        forceWrite: false,
        generate: genYaml,
        onWritten: deps.onDevenvYamlWritten,
      });
    }

    let message = messageForSplitJob(
      { mode: job.mode, mrIid: job.mrIid, message: decision.message },
      { defaultBranch: process.env.CI_DEFAULT_BRANCH || "main" },
    );
    const diskCold = consumeHint(
      job.projectId,
      job.mrIid,
      deps.sandboxBase,
    );
    if (diskCold || job.coldStartHint) {
      message = `${COLD_START_MESSAGE_PREFIX}${message}`;
    }

    const agentFile = join(deps.agencyRoot, "src", "agents", `${job.role}.ts`);
    const conversationId = flueConversationId({
      mrId: job.mrId,
      role: job.role,
      mode: job.mode,
    });
    const data = JSON.stringify({
      projectId: job.projectId,
      mrIid: job.mrIid,
      mrId: job.mrId,
      role: job.role,
      mode: job.mode,
    });

    const baseEnv = deps.flueEnv ?? process.env;
    const flueEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      KIT_AGENT_MODE: job.mode,
      CI_PROJECT_ID: job.projectId,
      CI_MERGE_REQUEST_IID: String(job.mrIid),
      CI_MERGE_REQUEST_ID: String(job.mrId),
    };

    const code = await deps.runFlue({
      agentFile,
      conversationId,
      message,
      data,
      cwd: sandboxDir,
      env: flueEnv,
    });

    if (code === 0) {
      await deps.completeJob(job.id);
    } else {
      await deps.failJob(job.id, `flue exited with code ${code}`);
    }
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    await deps.failJob(job.id, text);
  }
}
