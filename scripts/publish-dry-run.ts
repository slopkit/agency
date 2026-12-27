#!/usr/bin/env node
/**
 * What does a red dry run say?
 *
 *   node --experimental-strip-types scripts/publish-dry-run.ts \
 *     --status 1 --role agency-developer --output /tmp/build.log \
 *     --agents-dir agents --eval-budget 600 --kill-grace 30
 *
 * `scripts/ci-publish-agents.sh` runs `rig agent build agency-developer` and
 * keeps its output. `rig` maps every failed evaluation of
 * `.#rig.catalog.agents."<name>"` to one catch-all "agent not found … Create
 * it" line, even when the role's directory is in the checkout. On a build that
 * ended on its own non-zero verdict, this helper decides whether that advice
 * needs replacing: when the role directory is present it asks the evaluator
 * for the attribute's own error, and returns the role directory, the attribute
 * and the evaluator's words instead of the tool's advice. A budget trip is
 * never classified, and an unavailable or silent evaluator keeps the build's
 * output unchanged.
 *
 * Exit codes: the build's own status, always. 2 means this helper was
 * misconfigured and the shell keeps the build's output and status.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { cliFlags } from "../src/util/cli-args.ts";

/** The role the merge-request dry run builds. */
export const DRY_ROLE = "agency-developer";

/** The flags `rig` passes to `nix eval` for a catalog attribute. */
export const NIX_EVAL_FLAGS = [
  "--json",
  "--no-update-lock-file",
  "--no-write-lock-file",
] as const;

/** Exit codes the shell reads. Anything else is the build's own status. */
export const MISCONFIGURED = 2;

/** The catalog attribute `rig` evaluates for a role. */
export function catalogAttribute(role: string): string {
  return `.#rig.catalog.agents."${role}"`;
}

/** What one evaluator run answered, or null when it could not answer. */
export type EvaluatorAnswer = {
  status: number;
  output: string;
};

export type Evaluator = (attribute: string) => EvaluatorAnswer | null;

export type DryRunDecision = {
  /** Every line the trace prints for this result, in order. */
  lines: string[];
  /** The build's own exit status, whatever the helper decided. */
  exitStatus: number;
};

export type DryRunInput = {
  buildStatus: number;
  buildOutput: string;
  role: string;
  /** Directory names present under `agents/`, e.g. `agency-developer`. */
  roleDirs: readonly string[];
  evaluate?: Evaluator;
};

/**
 * The CLI's catch-all missing-agent advice, with the role it names. Anchored on
 * the whole line so another role's advice is not mistaken for this one's.
 */
const MISSING_AGENT_ADVICE =
  /^\s*error: agent '([^']+)' not found \(agents\/([^)]+)\)\. Create it: rig agent new (\S+)\s*$/;

/** True when the line is the tool's missing-agent advice for this role. */
export function isMissingAgentAdvice(line: string, role: string): boolean {
  const match = MISSING_AGENT_ADVICE.exec(line);
  return (
    match !== null &&
    match[1] === role &&
    match[2] === role &&
    match[3] === role
  );
}

/** Split kept output into lines, keeping everything but one final newline. */
function outputLines(text: string): string[] {
  if (text === "") return [];
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.split("\n");
}

/**
 * The one decision: what a dry run prints and what it exits with.
 *
 * The build's output is returned unchanged unless the tool claimed the role was
 * missing while the directory is present and an evaluator actually answered.
 * A budget trip (124 or 137) is never classified and never reaches the
 * evaluator.
 */
export function decideDryRun(input: DryRunInput): DryRunDecision {
  const keptLines = outputLines(input.buildOutput);
  const unchanged: DryRunDecision = {
    lines: keptLines,
    exitStatus: input.buildStatus,
  };

  if (
    input.buildStatus === 0 ||
    input.buildStatus === 124 ||
    input.buildStatus === 137
  ) {
    return unchanged;
  }

  if (!keptLines.some((line) => isMissingAgentAdvice(line, input.role))) {
    return unchanged;
  }
  if (!input.roleDirs.includes(input.role)) {
    return unchanged;
  }

  const attribute = catalogAttribute(input.role);
  const answer = input.evaluate?.(attribute) ?? null;
  // An evaluator that is absent, timed out, or answered nothing is not an
  // answer: keep what the build said rather than replace it with a guess.
  if (answer === null || answer.output.trim() === "") {
    return unchanged;
  }

  const remaining = keptLines.filter(
    (line) => !isMissingAgentAdvice(line, input.role),
  );
  const header = `ERROR: dry-run build failed: role=${input.role} directory=agents/${input.role} attribute=${attribute}`;
  return {
    lines: [...remaining, header, ...outputLines(answer.output)],
    exitStatus: input.buildStatus,
  };
}

/** Keep both streams of the evaluator in the order they were captured. */
function combineStreams(stdout: string, stderr: string): string {
  if (stdout === "") return stderr;
  if (stderr === "") return stdout;
  const separator = stdout.endsWith("\n") ? "" : "\n";
  return `${stdout}${separator}${stderr}`;
}

/**
 * The evaluator the CLI entry point injects: `nix eval` with the CLI's flags,
 * bounded by coreutils `timeout` so a cold or unreachable input cannot turn a
 * fast red into the job timeout. A trip, a missing `nix` or a signal yields no
 * answer.
 */
export function nixEvaluator(
  budgetSeconds: number,
  graceSeconds: number,
): Evaluator {
  return (attribute) => {
    const result = spawnSync(
      "timeout",
      [
        `--kill-after=${graceSeconds}`,
        String(budgetSeconds),
        "nix",
        "eval",
        ...NIX_EVAL_FLAGS,
        attribute,
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    if (result.error) return null;
    const status = result.status;
    if (
      status === null ||
      status === 124 ||
      status === 137 ||
      status === 127
    ) {
      return null;
    }
    return {
      status,
      output: combineStreams(result.stdout ?? "", result.stderr ?? ""),
    };
  };
}

/** The directories present under `agents/`, or none when it cannot be read. */
export function roleDirsIn(agentsDir: string): string[] {
  try {
    return readdirSync(agentsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export const USAGE =
  "usage: publish-dry-run.ts --status N --role NAME --output FILE --agents-dir DIR --eval-budget SECONDS --kill-grace SECONDS";

function parseNonNegativeInt(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export type RunOptions = {
  args: string[];
  log?: (line: string) => void;
  logError?: (line: string) => void;
  /** Test seam: replaces the `nix eval` evaluator. */
  evaluate?: (
    attribute: string,
    budgetSeconds: number,
    graceSeconds: number,
  ) => EvaluatorAnswer | null;
  /** Test seam: replaces the `agents/` directory read. */
  listRoleDirs?: (agentsDir: string) => string[];
};

export function run({
  args,
  log = console.log,
  logError = console.error,
  evaluate,
  listRoleDirs = roleDirsIn,
}: RunOptions): number {
  let status: number | null = null;
  let role: string | null = null;
  let outputFile: string | null = null;
  let agentsDir = "agents";
  let evalBudget = 600;
  let killGrace = 30;
  for (const { flag, arg, value } of cliFlags(args)) {
    if (flag === "--status") {
      status = parseNonNegativeInt(value());
      if (status === null) {
        logError("publish-dry-run: --status needs a non-negative exit status");
        logError(USAGE);
        return MISCONFIGURED;
      }
    } else if (flag === "--role") {
      role = value() ?? null;
      if (role === null || role === "") {
        logError("publish-dry-run: --role needs a role name");
        logError(USAGE);
        return MISCONFIGURED;
      }
    } else if (flag === "--output") {
      outputFile = value() ?? null;
      if (outputFile === null) {
        logError("publish-dry-run: --output needs a file path");
        logError(USAGE);
        return MISCONFIGURED;
      }
    } else if (flag === "--agents-dir") {
      agentsDir = value() ?? "agents";
    } else if (flag === "--eval-budget") {
      const parsed = parseNonNegativeInt(value());
      if (parsed === null) {
        logError("publish-dry-run: --eval-budget needs a number of seconds");
        logError(USAGE);
        return MISCONFIGURED;
      }
      evalBudget = parsed;
    } else if (flag === "--kill-grace") {
      const parsed = parseNonNegativeInt(value());
      if (parsed === null) {
        logError("publish-dry-run: --kill-grace needs a number of seconds");
        logError(USAGE);
        return MISCONFIGURED;
      }
      killGrace = parsed;
    } else {
      logError(`publish-dry-run: unknown argument: ${arg}`);
      logError(USAGE);
      return MISCONFIGURED;
    }
  }
  if (status === null) {
    logError("publish-dry-run: --status is required (the build's exit status)");
    logError(USAGE);
    return MISCONFIGURED;
  }
  if (role === null) {
    logError("publish-dry-run: --role is required (the role that was built)");
    logError(USAGE);
    return MISCONFIGURED;
  }
  if (outputFile === null) {
    logError("publish-dry-run: --output is required (the build's kept output)");
    logError(USAGE);
    return MISCONFIGURED;
  }

  let buildOutput = "";
  try {
    buildOutput = readFileSync(outputFile, "utf8");
  } catch {
    buildOutput = "";
  }
  const evaluator: Evaluator = evaluate
    ? (attribute) => evaluate(attribute, evalBudget, killGrace)
    : nixEvaluator(evalBudget, killGrace);
  const decision = decideDryRun({
    buildStatus: status,
    buildOutput,
    role,
    roleDirs: listRoleDirs(agentsDir),
    evaluate: evaluator,
  });
  for (const line of decision.lines) log(line);
  return decision.exitStatus;
}

if (import.meta.main) {
  process.exitCode = run({ args: process.argv.slice(2) });
}
