/**
 * The indexer's one write tool: runs a project page's `verify:` lines in the
 * session checkout before the write reaches the memory service.
 *
 * The catalog in `src/indexer/verify.ts` owns the grammar and the runner; this
 * module only decides which writes are checked, runs the parsed lines in order,
 * and refuses before the memory call when the page must not be committed. A
 * project is in dry run until it is named in `KIT_INDEXER_ENFORCED_PROJECTS` at
 * session create (`src/indexer/enforcement.ts`): dry run reports and writes,
 * enforced refuses a failing check. A parse error refuses in both states, since
 * the grammar is closed regardless of enforcement.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../../errors.ts";
import { indexerSessionEnforced } from "../../indexer/enforcement.ts";
import { projectRoot } from "../../indexer/slug.ts";
import {
  parseVerify,
  runVerify,
  verifyLine,
  type VerifyCheck,
  type VerifyContext,
  type VerifyOutcome,
  type VerifyRunner,
} from "../../indexer/verify.ts";
import {
  memoryLayerFromEnv,
  memorySessionKey,
} from "../../memory/backend.ts";
import { memoryWriteTool } from "../../memory/core.ts";
import { memoryTurn } from "../../memory/layer.ts";
import { callMemoryTool } from "../../memory/mcp-call.ts";
import { resolveMemoryPath } from "../../memory/paths.ts";
import { runProcess } from "../../util/process.ts";
import { assertAllowed } from "./acl.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";

export type IndexerWriteData = {
  scope: "shared" | "role";
  path: string;
  content: string;
};

/** The memory layer's write answer in the built-in tool's field shape when it can be read. */
export type IndexerMemoryAnswer = {
  path?: string;
  committed?: boolean;
  sha?: string;
  attempts?: number;
  error: string;
  fileUrl?: string;
  commitUrl?: string;
  /** The mem service's verbatim text answer on the layer backend. */
  memory?: string;
};

export type IndexerChecks = {
  ran: number;
  passed: number;
  failed: number;
  unavailable: number;
  timedOut: number;
  outcomes: string[];
  parseErrors: string[];
};

export type IndexerWriteState = "dry-run" | "enforced";
export type IndexerWriteDecision =
  | "written"
  | "would-refuse"
  | "refused"
  | "failed";

export type IndexerWriteOutput = IndexerMemoryAnswer & {
  state?: IndexerWriteState;
  decision?: IndexerWriteDecision;
  checkout?: string;
  checks?: IndexerChecks;
  report?: string;
};

export type IndexerWriteDeps = {
  /** The session checkout checks run in (`CI_PROJECT_DIR` or cwd). */
  dir?: string;
  /** The session context's project path, never read from `process.env`. */
  projectPath?: string;
  env?: NodeJS.ProcessEnv;
  /** Override the session's enforced state (tests). */
  enforced?: boolean;
  timeoutMs?: number;
  run?: VerifyRunner;
  readManifest?: VerifyContext["readManifest"];
  pipelineGreen?: VerifyContext["pipelineGreen"];
  checkoutSha?: () => Promise<string>;
  /** Forwarding seam; defaults to the session's memory backend. */
  forward?: (data: IndexerWriteData) => Promise<IndexerMemoryAnswer>;
  fetchImpl?: typeof fetch;
};

const CHECKOUT_SHA_TIMEOUT_MS = 10_000;

function checkoutDir(deps: IndexerWriteDeps, env: NodeJS.ProcessEnv): string {
  return deps.dir ?? env.CI_PROJECT_DIR ?? process.cwd();
}

async function readPackageManifest(
  dir: string,
): Promise<{ scripts?: Record<string, string> }> {
  const text = await readFile(join(dir, "package.json"), "utf8");
  return JSON.parse(text) as { scripts?: Record<string, string> };
}

async function readCheckoutSha(
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  try {
    const result = await runProcess("git", ["rev-parse", "HEAD"], dir, {
      timeoutMs: CHECKOUT_SHA_TIMEOUT_MS,
    });
    const sha = result.stdout.trim();
    if (result.code === 0 && sha) return sha;
  } catch {
    // Fall through to the session's scheduled commit, then "unknown".
  }
  return env.KIT_COMMIT_SHA?.trim() || "unknown";
}

function pipelineGreenFor(forge: ToolContext["forge"]): NonNullable<
  VerifyContext["pipelineGreen"]
> {
  return async () => {
    try {
      const run = await forge.latestDefaultBranchPipeline();
      if (!run) return { ok: false, detail: "no default-branch pipeline" };
      const url = run.url ? ` ${run.url}` : "";
      return run.status === "success"
        ? { ok: true, detail: `pipeline ${run.id} success${url}` }
        : { ok: false, detail: `pipeline ${run.id} ${run.status}${url}` };
    } catch (error) {
      return {
        ok: false,
        unavailable: true,
        detail: `pipeline request failed: ${errorMessage(error)}`,
      };
    }
  };
}

function memoryAnswerFromText(
  text: string,
  error: string,
): IndexerMemoryAnswer {
  if (error) return { committed: false, attempts: 0, error };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      return {
        ...(typeof record.path === "string" ? { path: record.path } : {}),
        ...(typeof record.committed === "boolean"
          ? { committed: record.committed }
          : {}),
        ...(typeof record.sha === "string" ? { sha: record.sha } : {}),
        ...(typeof record.attempts === "number"
          ? { attempts: record.attempts }
          : {}),
        error: typeof record.error === "string" ? record.error : "",
        ...(typeof record.fileUrl === "string"
          ? { fileUrl: record.fileUrl }
          : {}),
        ...(typeof record.commitUrl === "string"
          ? { commitUrl: record.commitUrl }
          : {}),
        memory: text,
      };
    }
  } catch {
    // The mem service may answer plain text; carry it verbatim.
  }
  // The tool call succeeded; mem commits on its write.
  return { committed: true, error: "", memory: text };
}

async function defaultForward(
  ctx: ToolContext,
  data: IndexerWriteData,
  step: StepRunner,
  env: NodeJS.ProcessEnv,
  fetchImpl?: typeof fetch,
): Promise<IndexerMemoryAnswer> {
  const layer = memoryLayerFromEnv(env);
  if (!layer) return await memoryWriteTool(ctx, data, step);
  const caller = {
    harness: "flue",
    session: memorySessionKey({
      projectId: ctx.projectId,
      mrIid: ctx.mrIid,
      role: "indexer",
      env,
    }),
    role: "indexer",
    turn: memoryTurn(),
  };
  const answer = await step.do("write", () =>
    callMemoryTool(layer.url, "write", data, {
      caller,
      ...(fetchImpl ? { fetchImpl } : {}),
    }));
  return memoryAnswerFromText(answer.text, answer.error);
}

type VerifyLine = { line: number; text: string };

const VERIFY_LINE = /^\s*(?:[-*+]\s+)?(verify:.*)$/i;

function verifyLinesIn(content: string): VerifyLine[] {
  const out: VerifyLine[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const match = VERIFY_LINE.exec(lines[i]!);
    if (match) {
      out.push({ line: i + 1, text: match[1]!.trim() });
    }
  }
  return out;
}

type CheckedPage =
  | { kind: "unchecked" }
  | { kind: "invalid"; error: string }
  | { kind: "checked"; path: string };

function checkedPage(
  data: IndexerWriteData,
  projectPath: string,
): CheckedPage {
  if (!projectPath) return { kind: "unchecked" };
  let normalized: string;
  try {
    normalized = resolveMemoryPath({
      scope: data.scope,
      role: "indexer",
      path: data.path,
    });
  } catch (error) {
    return { kind: "invalid", error: errorMessage(error) };
  }
  let root: string;
  try {
    root = `shared/${projectRoot(projectPath)}/`;
  } catch (error) {
    return { kind: "invalid", error: errorMessage(error) };
  }
  if (!normalized.startsWith(root)) return { kind: "unchecked" };
  const rest = normalized.slice(root.length);
  // The map job owns `meta.md` and the code map; a write to either passes
  // through as before.
  if (!rest || rest === "meta.md" || rest.startsWith("code-map/")) {
    return { kind: "unchecked" };
  }
  return { kind: "checked", path: normalized };
}

type CheckOutcome = {
  line: number;
  check: VerifyCheck;
  outcome: VerifyOutcome;
};

function countChecks(
  outcomes: CheckOutcome[],
): Pick<
  IndexerChecks,
  "ran" | "passed" | "failed" | "unavailable" | "timedOut"
> {
  const ran = outcomes.length;
  const passed =
    outcomes.filter((o) => o.outcome.ok && !o.outcome.timedOut).length;
  const unavailable =
    outcomes.filter((o) => !o.outcome.timedOut && o.outcome.unavailable).length;
  const timedOut = outcomes.filter((o) => o.outcome.timedOut).length;
  const failed = ran - passed - unavailable - timedOut;
  return { ran, passed, failed, unavailable, timedOut };
}

function countsLine(counts: Pick<
  IndexerChecks,
  "ran" | "passed" | "failed" | "unavailable" | "timedOut"
>): string {
  if (counts.ran === 0) return "checks ran: 0";
  return `checks ran: ${counts.ran} (passed ${counts.passed}, failed ${counts.failed}, unavailable ${counts.unavailable}, timed-out ${counts.timedOut})`;
}

function firstLine(report: string): string {
  return report.split("\n", 1)[0] ?? report;
}

export async function indexerWriteTool(
  ctx: ToolContext,
  data: IndexerWriteData,
  step: StepRunner,
  deps: IndexerWriteDeps = {},
): Promise<IndexerWriteOutput> {
  assertAllowed(ctx, "memory.write");
  const env = deps.env ?? process.env;
  const projectPath = (deps.projectPath ?? ctx.projectPath ?? "").trim();
  const forward = deps.forward ??
    ((input: IndexerWriteData) => defaultForward(ctx, input, step, env, deps.fetchImpl));

  const page = checkedPage(data, projectPath);
  if (page.kind === "unchecked") return await forward(data);

  const enforced = deps.enforced ?? indexerSessionEnforced(env);
  const state: IndexerWriteState = enforced ? "enforced" : "dry-run";
  if (page.kind === "invalid") {
    const report =
      `indexer write refused (${state}): ${page.error}; the page was not written.`;
    return {
      path: data.path,
      committed: false,
      attempts: 0,
      error: report,
      state,
      decision: "refused",
      report,
    };
  }
  const dir = checkoutDir(deps, env);
  const checkout = await (deps.checkoutSha ?? (() => readCheckoutSha(dir, env)))();

  const parsed = verifyLinesIn(data.content).map((entry) => ({
    ...entry,
    parsed: parseVerify(entry.text),
  }));
  const parseErrors = parsed.flatMap((entry) =>
    "error" in entry.parsed
      ? [`line ${entry.line}: ${entry.text} -> ${entry.parsed.error}`]
      : []
  );
  if (parseErrors.length > 0) {
    const checks: IndexerChecks = {
      ran: 0,
      passed: 0,
      failed: 0,
      unavailable: 0,
      timedOut: 0,
      outcomes: [],
      parseErrors,
    };
    const report = [
      `indexer write refused (${state}): ${parseErrors.length} unparseable verify line${
        parseErrors.length === 1 ? "" : "s"
      }; the page was not written.`,
      ...parseErrors.map((line) => `  ${line}`),
      `  checkout ${checkout}`,
    ].join("\n");
    return {
      path: page.path,
      committed: false,
      attempts: 0,
      error: firstLine(report),
      state,
      decision: "refused",
      checkout,
      checks,
      report,
    };
  }

  const verifyContext: VerifyContext = {
    dir,
    ...(deps.run ? { run: deps.run } : {}),
    readManifest: deps.readManifest ?? (() => readPackageManifest(dir)),
    pipelineGreen: deps.pipelineGreen ?? pipelineGreenFor(ctx.forge),
    ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
  };
  const outcomes: CheckOutcome[] = [];
  for (const entry of parsed) {
    if (!("check" in entry.parsed)) continue;
    const outcome = await runVerify(entry.parsed.check, verifyContext);
    outcomes.push({ line: entry.line, check: entry.parsed.check, outcome });
  }
  const counts = countChecks(outcomes);
  const failing = counts.failed + counts.timedOut;
  const outcomeLines = outcomes.map(({ line, check, outcome }) =>
    `line ${line}: ${verifyLine(check, outcome)}`
  );
  const checks: IndexerChecks = {
    ...counts,
    outcomes: outcomeLines,
    parseErrors: [],
  };

  if (enforced && failing > 0) {
    const report = [
      `indexer write refused (${state}): ${failing} of ${counts.ran} checks failed; the page was not written.`,
      `  ${countsLine(counts)}`,
      ...outcomeLines.map((line) => `  ${line}`),
      `  checkout ${checkout}`,
    ].join("\n");
    return {
      path: page.path,
      committed: false,
      attempts: 0,
      error: firstLine(report),
      state,
      decision: "refused",
      checkout,
      checks,
      report,
    };
  }

  let answer: IndexerMemoryAnswer;
  try {
    answer = await forward(data);
  } catch (error) {
    answer = { committed: false, attempts: 0, error: errorMessage(error) };
  }
  const writeError = answer.error || (answer.committed === false
    ? "the memory write did not commit"
    : "");
  const wouldRefuse = !enforced && failing > 0;
  const decision: IndexerWriteDecision = writeError
    ? "failed"
    : wouldRefuse
      ? "would-refuse"
      : "written";

  const status = writeError
    ? wouldRefuse
      ? `indexer write failed (${state}): ${failing} of ${counts.ran} checks failed (would refuse on an enforced project), and the memory write failed; the page was not written.`
      : `indexer write failed (${state}): ${countsLine(counts)}; the page was not written.`
    : wouldRefuse
      ? `indexer write would refuse (${state}): ${failing} of ${counts.ran} checks failed; the page was written in dry run.`
      : `indexer write written (${state}): ${countsLine(counts)}; the page was written.`;
  const report = [
    status,
    ...(writeError ? [`  memory: ${writeError}`] : []),
    ...outcomeLines.map((line) => `  ${line}`),
    `  checkout ${checkout}`,
  ].join("\n");

  return {
    ...answer,
    path: answer.path ?? page.path,
    committed: writeError ? false : (answer.committed ?? true),
    attempts: answer.attempts ?? 0,
    error: writeError,
    state,
    decision,
    checkout,
    checks,
    report,
  };
}
