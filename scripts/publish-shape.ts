#!/usr/bin/env node
/**
 * Was that call the CLI refusing the ref *shape*, and does the run stop there?
 *
 *   node --experimental-strip-types scripts/publish-shape.ts \
 *     --planned 22 --cli 0.5.1 \
 *     --call 'repo.slopkit.dev/agents/agency-developer:latest|1|/tmp/call-1.log' \
 *     [--call ...]
 *
 * `scripts/ci-publish-agents.sh` asks this after a call fails, handing over every
 * call the loop has made so far. A refusal of the ref shape is a property of
 * every ref the run would write, not of one role, so the run ends there instead
 * of spending a minute per remaining call: on 2026-12-02 twenty-two identical
 * refusals buried the one fact that mattered and no line named the CLI that
 * refused them.
 *
 * The refusal is recognised by the CLI's own line, not by the exit code — a
 * genuine registry failure also exits 1:
 *
 *   error: invalid image 'repo.slopkit.dev/agents/agency-developer@latest' — tags
 *   use ':' (name:tag); '@' names a runner
 *
 * and only when it names the ref this call tried. A later CLI that rewords the
 * line falls back to one line per failed target: degraded, not silent. What the
 * shape must be is pinned by the check beside it (`src/ci/publish-agents.test.ts`
 * runs the publisher's print mode), so a ref this CLI refuses reds the merge
 * request that introduces it.
 *
 * Exit codes: 0 the run continues, 3 the run must stop and the refusal line was
 * printed, 2 this check was misconfigured — the caller then behaves as if the
 * check were unavailable and attempts every target.
 */
import { readFileSync } from "node:fs";

/**
 * How a publish ref separates its name from its tag. The CLI reserved `@` for a
 * runner in 0.5.1 (rig ADR `2026-11-29-universal-address-oci-images-adr.md`).
 * The registry's tag *cards* are the read-back's address, never a publish
 * ref: an agent card and a layer card both answer `name/tags/tag`
 * (`scripts/assert-publish-freshness.ts` owns the address).
 */
export const REF_SHAPE = "name:tag";

/** Exit codes the shell reads. Anything else means "no decision". */
export const CONTINUE = 0;
export const STOP = 3;
export const MISCONFIGURED = 2;

/**
 * The CLI's refusal, with the ref it quotes. Anchored on the word `error` so a
 * role's own log line cannot be mistaken for it, and multi-line so it matches
 * wherever in the kept output it fell.
 */
const INVALID_IMAGE = /^\s*error: invalid image '([^']+)'/m;

/** One call the publish loop made, as the loop holds it. */
export type PublishCallRecord = {
  /** The ref the call tried. */
  ref: string;
  /** The call's exit status; 0 means the tag was written. */
  status: number;
  /** The call's kept output. Empty for a call that succeeded. */
  output: string;
};

export type PublishOutcome = "published" | "shape-refusal" | "failed";

export type CallVerdict = {
  outcome: PublishOutcome;
  /** The ref the CLI quoted, when its output named one. */
  refusedRef: string | null;
  /** Why the outcome was reached, in the words a reader needs. */
  detail: string;
};

/** The ref the CLI quoted in a refusal, or null when the output carries none. */
function refusedImageRef(output: string): string | null {
  return INVALID_IMAGE.exec(output)?.[1] ?? null;
}

/**
 * What one call's outcome is. Exported on its own because it is the whole
 * judgement of the refusal: the shell supplies the record, so this is testable
 * with no CLI and no registry.
 */
export function classifyPublishCall(record: PublishCallRecord): CallVerdict {
  if (record.status === 0) {
    return {
      outcome: "published",
      refusedRef: null,
      detail: "the call wrote the tag",
    };
  }
  const quoted = refusedImageRef(record.output);
  if (quoted === null) {
    return {
      outcome: "failed",
      refusedRef: null,
      detail: `the call exited ${record.status} without refusing the ref shape`,
    };
  }
  if (quoted !== record.ref) {
    // A refusal about some other ref would stop a run over a shape the loop is
    // not writing: the role keeps its own failure line instead.
    return {
      outcome: "failed",
      refusedRef: quoted,
      detail:
        `the CLI refused ${JSON.stringify(quoted)}, not the ref this call tried`,
    };
  }
  return {
    outcome: "shape-refusal",
    refusedRef: quoted,
    detail: `the CLI refused ${JSON.stringify(quoted)} on shape: ${REF_SHAPE}`,
  };
}

export type StopDecision = {
  /** True when at least one call was a shape refusal. */
  stop: boolean;
  /** Calls whose output carried the CLI's refusal of the ref this run wrote. */
  refused: number;
  /** Calls the loop made. */
  attempted: number;
  /** Calls the loop made that wrote a tag. */
  published: number;
  /** Calls this run planned and never made, because it stopped. */
  skipped: number;
};

/**
 * The one decision: over the calls the loop has made, does it keep going?
 *
 * `planned` is how many calls the run would make if it ran to the end (a
 * target's every tag), so `skipped` states what an early stop saved rather than
 * leaving a reader to subtract.
 */
export function decidePublishRun(
  records: PublishCallRecord[],
  planned: number,
): StopDecision {
  const verdicts = records.map(classifyPublishCall);
  const refused = verdicts.filter((v) => v.outcome === "shape-refusal").length;
  const published = verdicts.filter((v) => v.outcome === "published").length;
  return {
    stop: refused > 0,
    refused,
    attempted: records.length,
    published,
    skipped: Math.max(0, planned - records.length),
  };
}

/**
 * The one line a refused run prints in place of its per-target failures. Names
 * the shape, the CLI version that refused it, and the counts: what the run
 * attempted, what it skipped once it knew.
 */
export function shapeRefusalLine(
  decision: StopDecision,
  cliVersion: string,
): string {
  return `ERROR: publish-agents shape refusal: refs must be ${REF_SHAPE}, cli=${
    cliVersion || "unknown"
  } refused=${decision.refused} attempted=${decision.attempted} skipped=${decision.skipped}`;
}

export const USAGE =
  "usage: publish-shape.ts --planned N --cli VERSION --call 'ref|status|output-file' [--call ...]";

/** One `--call` value, and the output the loop kept for it. */
export function parseCall(raw: string): PublishCallRecord | { error: string } {
  const firstSeparator = raw.indexOf("|");
  const secondSeparator = raw.indexOf("|", firstSeparator + 1);
  if (firstSeparator < 0 || secondSeparator < 0) {
    return { error: `--call wants ref|status|output-file, got ${raw}` };
  }
  const ref = raw.slice(0, firstSeparator);
  const status = Number(raw.slice(firstSeparator + 1, secondSeparator));
  if (ref === "") return { error: `--call carries no ref: ${raw}` };
  if (!Number.isInteger(status) || status < 0) {
    return {
      error: `--call carries no exit status: ${raw}`,
    };
  }
  const outputFile = raw.slice(secondSeparator + 1);
  let output = "";
  if (outputFile !== "") {
    try {
      output = readFileSync(outputFile, "utf8");
    } catch {
      // A kept output that cannot be read classifies as a plain failure, which
      // is what it already was before this check was asked.
      output = "";
    }
  }
  return { ref, status, output };
}

export type RunOptions = {
  args: string[];
  log?: (line: string) => void;
  logError?: (line: string) => void;
};

export function run({
  args,
  log = console.log,
  logError = console.error,
}: RunOptions): number {
  let planned: number | null = null;
  let cliVersion = "unknown";
  const records: PublishCallRecord[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const [flag, inline] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    const value = (): string | undefined => inline ?? args[++i];
    if (flag === "--planned") {
      const parsed = Number(value());
      if (!Number.isInteger(parsed) || parsed < 0) {
        logError("publish-shape: --planned needs a non-negative call count");
        logError(USAGE);
        return MISCONFIGURED;
      }
      planned = parsed;
    } else if (flag === "--cli") {
      cliVersion = value() ?? "unknown";
    } else if (flag === "--call") {
      const raw = value();
      if (raw === undefined) {
        logError("publish-shape: --call needs ref|status|output-file");
        logError(USAGE);
        return MISCONFIGURED;
      }
      const record = parseCall(raw);
      if ("error" in record) {
        logError(`publish-shape: ${record.error}`);
        logError(USAGE);
        return MISCONFIGURED;
      }
      records.push(record);
    } else {
      logError(`publish-shape: unknown argument: ${arg}`);
      logError(USAGE);
      return MISCONFIGURED;
    }
  }
  if (planned === null) {
    logError("publish-shape: --planned is required (the calls this run would make)");
    logError(USAGE);
    return MISCONFIGURED;
  }
  const decision = decidePublishRun(records, planned);
  if (!decision.stop) return CONTINUE;
  log(shapeRefusalLine(decision, cliVersion));
  return STOP;
}

if (import.meta.main) {
  // `run` answers 0, 3, or 2; the shell reads the code, not stdout.
  process.exitCode = run({ args: process.argv.slice(2) });
}
