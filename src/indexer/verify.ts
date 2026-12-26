/**
 * The closed catalog of checks a knowledge page may carry.
 *
 * A page is model-authored text, and a later run executes the check it names.
 * If the check were free-form shell, a model that had been reading MR comments
 * or transcripts could route an injected instruction into a command line. So a
 * check is an operation from this list plus its arguments, validated here, and
 * the model never supplies a command line. The catalog is also what makes a
 * check testable: a fake runner asserts the exact argv a check produces.
 */
import { runProcess, type ProcessResult } from "../util/process.ts";

export type VerifyCheck =
  | { op: "path-exists"; glob: string }
  | { op: "path-gone"; glob: string }
  | { op: "grep"; glob: string; pattern: string }
  | { op: "script"; name: string }
  | { op: "pipeline-green" };

export type VerifyParse = { check: VerifyCheck } | { error: string };

export type VerifyOutcome = {
  ok: boolean;
  /** What the check observed, short enough to put on a line. */
  detail: string;
  /** True when the check could not run at all (no pipeline client, no manifest). */
  unavailable?: boolean;
  /** True when the check outlived the run's timeout and was cut off. */
  timedOut?: boolean;
};

export type VerifyRunner = (
  command: string,
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<ProcessResult>;

export type VerifyContext = {
  /** Repository root the check runs in. */
  dir: string;
  run?: VerifyRunner;
  /** The project's package manifest, for `script`. */
  readManifest?: () => Promise<{ scripts?: Record<string, string> }>;
  /**
   * The latest default-branch pipeline, for `pipeline-green`. A request that
   * did not answer answers `unavailable`, never `ok: false` alone.
   */
  pipelineGreen?: () => Promise<{
    ok: boolean;
    detail: string;
    unavailable?: boolean;
  }>;
  timeoutMs?: number;
  /** A check that finds nothing is not a pass when the repository is absent. */
  maxDetail?: number;
};

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_DETAIL = 200;

/** Glob rules: repository-relative, no absolute or parent segment. */
function validGlob(glob: string): string | null {
  const value = glob.trim();
  if (!value) return "a glob is required";
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    return "the glob must be repository-relative";
  }
  if (value.split("/").includes("..")) return "the glob may not leave the repository";
  if (/\0/.test(value)) return "the glob contains a NUL";
  return null;
}

const SCRIPT_NAME = /^[A-Za-z0-9:._-]+$/;

/**
 * Parse one `verify:` line.
 *
 * The grammar is `op arg [arg…]`: a glob, or a glob and a pattern for `grep`, or
 * a script name. A pattern is everything after the glob, so a regex with spaces
 * survives without quoting rules.
 */
export function parseVerify(text: string): VerifyParse {
  const trimmed = text.replace(/^verify:\s*/i, "").trim();
  const [op, ...rest] = trimmed.split(/\s+/);
  switch (op) {
    case "path-exists":
    case "path-gone": {
      if (rest.length !== 1) return { error: `${op} takes exactly one glob` };
      const glob = rest[0]!;
      const invalid = validGlob(glob);
      return invalid ? { error: `${op}: ${invalid}` } : { check: { op, glob } };
    }
    case "grep": {
      if (rest.length < 2) return { error: "grep takes a glob and a pattern" };
      const glob = rest[0]!;
      const invalid = validGlob(glob);
      if (invalid) return { error: `grep: ${invalid}` };
      const pattern = trimmed.slice(trimmed.indexOf(glob) + glob.length).trim();
      if (!pattern) return { error: "grep: a pattern is required" };
      return { check: { op, glob, pattern } };
    }
    case "script": {
      if (rest.length !== 1) return { error: "script takes exactly one manifest script name" };
      const name = rest[0]!;
      if (!SCRIPT_NAME.test(name)) {
        return { error: "script: a name is letters, digits, `:`, `.`, `_`, or `-`" };
      }
      return { check: { op, name } };
    }
    case "pipeline-green":
      return rest.length === 0
        ? { check: { op } }
        : { error: "pipeline-green takes no arguments" };
    default:
      return {
        error:
          `unknown check "${op ?? ""}"; use path-exists, path-gone, grep, script, or pipeline-green`,
      };
  }
}

/** Render a check for a page. `parseVerify(renderVerify(c))` is the same check. */
export function renderVerify(check: VerifyCheck): string {
  switch (check.op) {
    case "path-exists":
    case "path-gone":
      return `${check.op} ${check.glob}`;
    case "grep":
      return `grep ${check.glob} ${check.pattern}`;
    case "script":
      return `script ${check.name}`;
    case "pipeline-green":
      return "pipeline-green";
  }
}

function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type RunAnswer =
  | { ok: true; result: ProcessResult }
  | { ok: false; outcome: VerifyOutcome };

async function runCheck(
  run: VerifyRunner,
  command: string,
  args: string[],
  timeoutMs: number,
  limit: number,
): Promise<RunAnswer> {
  try {
    return { ok: true, result: await run(command, args, { timeoutMs }) };
  } catch (error) {
    return {
      ok: false,
      outcome: {
        ok: false,
        unavailable: true,
        detail: clip(`cannot run ${command}: ${errorText(error)}`, limit),
      },
    };
  }
}

function timedOutMessage(
  result: ProcessResult,
  fallback: string,
  limit: number,
): string {
  const observed = result.stderr.trim();
  return clip(observed || fallback, limit);
}

/**
 * Run one check. A failure to run is `unavailable`, never a pass: an entry that
 * cannot be verified must not be reported as verified.
 */
export async function runVerify(
  check: VerifyCheck,
  ctx: VerifyContext,
): Promise<VerifyOutcome> {
  const run: VerifyRunner = ctx.run ??
    ((command, args, opts) =>
      runProcess(command, args, ctx.dir, {
        timeoutMs: opts?.timeoutMs ?? ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      }));
  const limit = ctx.maxDetail ?? DEFAULT_DETAIL;
  const timeoutMs = ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  switch (check.op) {
    case "path-exists":
    case "path-gone": {
      const answer = await runCheck(run, "rg", [
        "--files",
        "--glob",
        check.glob,
        "--null",
      ], timeoutMs, limit);
      if (!answer.ok) return answer.outcome;
      const result = answer.result;
      if (result.code === 124) {
        return {
          ok: false,
          timedOut: true,
          detail: timedOutMessage(result, `timed out after ${timeoutMs}ms`, limit),
        };
      }
      if (result.code !== 0 && result.code !== 1) {
        return { ok: false, detail: clip(result.stderr || `rg exited ${result.code}`, limit) };
      }
      const files = result.stdout.split("\0").filter(Boolean);
      if (check.op === "path-exists") {
        return {
          ok: files.length > 0,
          detail: files.length > 0
            ? clip(files.slice(0, 3).join(", "), limit)
            : `no file matches ${check.glob}`,
        };
      }
      return {
        ok: files.length === 0,
        detail: files.length === 0
          ? `no file matches ${check.glob}`
          : clip(`still present: ${files.slice(0, 3).join(", ")}`, limit),
      };
    }
    case "grep": {
      const answer = await runCheck(run, "rg", [
        "--files-with-matches",
        "--glob",
        check.glob,
        "--",
        check.pattern,
      ], timeoutMs, limit);
      if (!answer.ok) return answer.outcome;
      const result = answer.result;
      if (result.code === 124) {
        return {
          ok: false,
          timedOut: true,
          detail: timedOutMessage(result, `timed out after ${timeoutMs}ms`, limit),
        };
      }
      if (result.code !== 0 && result.code !== 1) {
        return { ok: false, detail: clip(result.stderr || `rg exited ${result.code}`, limit) };
      }
      const files = result.stdout.split("\n").filter(Boolean);
      return {
        ok: files.length > 0,
        detail: files.length > 0
          ? clip(files.slice(0, 3).join(", "), limit)
          : `no match for /${check.pattern}/ in ${check.glob}`,
      };
    }
    case "script": {
      if (!ctx.readManifest) {
        return { ok: false, unavailable: true, detail: "no package manifest reader" };
      }
      let manifest: { scripts?: Record<string, string> };
      try {
        manifest = await ctx.readManifest();
      } catch (error) {
        return {
          ok: false,
          unavailable: true,
          detail: `cannot read the manifest: ${(error as Error).message}`,
        };
      }
      if (!manifest.scripts || !(check.name in manifest.scripts)) {
        return {
          ok: false,
          unavailable: true,
          detail: `no "${check.name}" script in the package manifest`,
        };
      }
      const answer = await runCheck(
        run,
        "npm",
        ["run", "--silent", check.name],
        timeoutMs,
        limit,
      );
      if (!answer.ok) return answer.outcome;
      const result = answer.result;
      if (result.code === 124) {
        return {
          ok: false,
          timedOut: true,
          detail: timedOutMessage(
            result,
            `npm run ${check.name} timed out after ${timeoutMs}ms`,
            limit,
          ),
        };
      }
      return {
        ok: result.code === 0,
        detail: result.code === 0
          ? `npm run ${check.name} exited 0`
          : clip(`npm run ${check.name} exited ${result.code}: ${result.stderr}`, limit),
      };
    }
    case "pipeline-green": {
      if (!ctx.pipelineGreen) {
        return { ok: false, unavailable: true, detail: "no pipeline client" };
      }
      let result: { ok: boolean; detail: string; unavailable?: boolean };
      try {
        result = await ctx.pipelineGreen();
      } catch (error) {
        return {
          ok: false,
          unavailable: true,
          detail: clip(`pipeline request failed: ${errorText(error)}`, limit),
        };
      }
      return {
        ok: result.ok,
        detail: clip(result.detail, limit),
        ...(result.unavailable ? { unavailable: true } : {}),
      };
    }
  }
}

/** Render a run's result as the one line a page or a log carries. */
export function verifyLine(check: VerifyCheck, outcome: VerifyOutcome): string {
  const state = outcome.timedOut
    ? "timed-out"
    : outcome.unavailable
      ? "unavailable"
      : outcome.ok
        ? "ok"
        : "failed";
  return `${renderVerify(check)} -> ${state}: ${outcome.detail}`;
}
