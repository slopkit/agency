#!/usr/bin/env node
/**
 * Fail the publish job when a tag it just wrote still carries an older
 * timestamp, or when the registry did not answer at all.
 *
 *   node --experimental-strip-types scripts/assert-publish-freshness.ts \
 *     --started 2026-11-11T16:00:00Z [--host repo.slopkit.dev] \
 *     [--tag latest] [--tag 1a2b3c4] [--role developer ...] [--layer chromium ...] \
 *     [--unchanged chromium ...] [--skew-s 300]
 *
 * `rig publish` exits 0 for every role it accepted, and says nothing about the
 * ones it skipped: on 2026-11-11 the developer, reviewer and operator images
 * were three days old beside a green pipeline. The registry's `last-modified`
 * on each tag is what it actually holds, so this reads both tags of every role
 * back and compares them with the pipeline that published them. A layer
 * (`--layer chromium`) is read the same way: the chromium publish runs alone on
 * the default branch so its closure reaches the cache before the roles publish.
 *
 * Verdicts per tag:
 *
 * - `moved` — `last-modified` is inside this run's window
 * - `already-published` — an immutable tag (`--immutable-tag`, the commit tag)
 *   that the registry answers for: it names this commit, so an older timestamp
 *   is the same artifact and a retried job must not red on it
 * - `unchanged` — a target the run named with `--unchanged`: the publish itself
 *   printed `unchanged (<storePath>)`, so the registry holding an older tag is
 *   the same artifact. A layer publish by name takes this path when the layer
 *   was already there, and its tag is deliberately not rewritten.
 * - `stale` — the tag is older than the run start beyond the skew tolerance
 * - `absent` — the registry answers `404` for the tag
 * - `unreadable` — another status, no `last-modified`, an unparseable one, or
 *   a read that threw. A cached or refused answer is a distinct red here, not a
 *   stale tag and not a green.
 *
 * The five-minute default tolerance is runner/registry clock skew. The drift
 * this catches is days, so the tolerance cannot hide it.
 *
 * Exit codes: 0 every tag moved, 1 any tag not moved, 2 this check was
 * misconfigured.
 */
import { errorMessage } from "../src/errors.ts";
import { readdirSync } from "node:fs";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** The tolerance between this run's start and a fresh tag's timestamp. */
const DEFAULT_SKEW_S = 300;
/** One probe; a registry that has not answered in this long has not answered. */
const PROBE_TIMEOUT_MS = 15_000;

export const USAGE =
  "usage: assert-publish-freshness.ts --started ISO [--host H] [--tag T]... [--immutable-tag T]... [--role R]... [--layer L]... [--unchanged T]... [--skew-s S]";

/** One answer: what the registry said about a tag, or the error the read threw. */
export type ReadAnswer =
  | { status: number; lastModified: string | null }
  | { error: string };

/** What the answer means for this run. The check asks this, not the status. */
export type TagVerdict =
  | "moved"
  | "already-published"
  /**
   * The publish itself reported this layer's storePath unchanged, so the older
   * tag is the same artifact the registry already held. Only a layer the run
   * named with `--unchanged` can reach this; a silent skip still reads stale.
   */
  | "unchanged"
  | "stale"
  | "absent"
  | "unreadable";

export type TagReading = {
  role: string;
  tag: string;
  answer: ReadAnswer;
  verdict: TagVerdict;
  /** Why the verdict was reached, in the words the red line uses. */
  detail: string;
};

export type Options = {
  host: string;
  roles: string[];
  /** Composed layers published on their own, read like a role. */
  layers: string[];
  /** Targets whose publish reported the artifact unchanged; an old tag is fine. */
  unchanged: string[];
  tags: string[];
  /** Tags that name a commit: their presence is the proof, not their age. */
  immutableTags: string[];
  started: Date;
  skewS: number;
};

/** `agents/agency-<role>`, i.e. every directory the publish loop walks. */
export function workspaceRoles(dir = "agents"): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("agency-"))
    .map((e) => e.name.slice("agency-".length))
    .sort();
}

/**
 * The registry's tag-card address, and the one place it is built.
 *
 * Both kinds keep a tag card at `name/tags/tag`, which is where the CLI has
 * written cards since slopkit/rig 0.5.1 (`cards under /tags/`). The 2026-12-06
 * probe that found an agent's `/tags/tag` absent ran before any agent publish
 * on that CLI had succeeded; the `name@tag` cards it did find are the 0.4.x
 * writes, frozen at 2026-11-29, and reading them calls every fresh agent tag
 * stale or absent. Neither is a publish ref: the publisher writes `name:tag`
 * since the CLI reserved `@` for a runner, so the write and read grammars live
 * apart on purpose.
 */
export function cardUrl(
  host: string,
  kind: "agents" | "layers",
  name: string,
  tag: string,
): string {
  const image = kind === "agents" ? `agency-${name}` : name;
  return `https://${host}/${kind}/${image}/tags/${tag}`;
}

export function imageUrl(host: string, role: string, tag: string): string {
  return cardUrl(host, "agents", role, tag);
}

/** A layer image, which the registry keys under `layers/` rather than `agents/`. */
export function layerImageUrl(host: string, layer: string, tag: string): string {
  return cardUrl(host, "layers", layer, tag);
}

/**
 * What one answer means for a run that started at `startedMs`.
 *
 * Exported because it is the whole judgement: the fetch only supplies the
 * answer, so the decision is testable with no registry.
 */
export function classifyTagAnswer(
  answer: ReadAnswer,
  startedMs: number,
  skewMs: number,
  immutable = false,
): { verdict: TagVerdict; detail: string } {
  if ("error" in answer) {
    return { verdict: "unreadable", detail: `read failed: ${answer.error}` };
  }
  const { status } = answer;
  if (status === 404) {
    return { verdict: "absent", detail: "the registry has no such tag" };
  }
  if (status < 200 || status >= 300) {
    return {
      verdict: "unreadable",
      detail: `the registry answered ${status}, so the tag could not be read`,
    };
  }
  const raw = answer.lastModified;
  if (!raw) {
    return {
      verdict: "unreadable",
      detail: `the registry answered ${status} with no last-modified header`,
    };
  }
  const written = Date.parse(raw);
  if (Number.isNaN(written)) {
    return {
      verdict: "unreadable",
      detail: `last-modified ${JSON.stringify(raw)} is not a date`,
    };
  }
  if (immutable) {
    // The commit tag names the commit, so the registry holding it is the whole
    // fact: a second run on the same commit finds the artifact it wrote. Its
    // absence is still a red, and a missing or unreadable timestamp still is.
    return {
      verdict: "already-published",
      detail: `last-modified ${
        new Date(written).toISOString()
      } — the tag names this commit, so it is the artifact this run would write`,
    };
  }
  if (written < startedMs - skewMs) {
    return {
      verdict: "stale",
      detail: `last-modified ${
        new Date(written).toISOString()
      } is older than this run's start ${
        new Date(startedMs).toISOString()
      } beyond the ${Math.round(skewMs / 1000)}s tolerance`,
    };
  }
  return {
    verdict: "moved",
    detail: `last-modified ${new Date(written).toISOString()}`,
  };
}

/**
 * The one line each probe prints: the HTTP status is always visible, so a
 * refused or cached answer reads differently from a tag that did not move.
 */
export function probeLine(reading: TagReading): string {
  const head = `read ${reading.role}@${reading.tag}`;
  const { answer } = reading;
  if ("error" in answer) {
    return `${head} status=error verdict=${reading.verdict} error=${JSON.stringify(answer.error)}`;
  }
  const written = answer.lastModified === null
    ? ""
    : ` last-modified=${answer.lastModified}`;
  return `${head} status=${answer.status} verdict=${reading.verdict}${written}`;
}

/** The red line: what the tag is, and what the registry said about it. */
export function failureLine(reading: TagReading): string {
  return `ERROR: ${reading.verdict.toUpperCase()} ${reading.role}@${reading.tag} ${reading.detail}`;
}

/** One HEAD, with its headers: what the registry holds for this tag. */
async function readTag(
  fetchImpl: FetchImpl,
  url: string,
): Promise<ReadAnswer> {
  try {
    const res = await fetchImpl(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const lastModified = res.headers.get("last-modified");
    await res.body?.cancel();
    return { status: res.status, lastModified };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export type FreshnessOptions = {
  host: string;
  roles: string[];
  /** Composed layers published on their own; empty in the role read-back. */
  layers?: string[];
  /** Targets whose publish reported the artifact unchanged; an old tag is fine. */
  unchanged?: string[];
  tags: string[];
  /** Tags that name a commit; see `classifyTagAnswer`. */
  immutableTags?: string[];
  started: Date;
  skewS?: number;
  fetchImpl: FetchImpl;
  log?: (line: string) => void;
  logError?: (line: string) => void;
};

export type FreshnessRun = {
  readings: TagReading[];
  failures: TagReading[];
};

/**
 * Read every role's (and every named layer's) every tag back, print one line
 * per probe, and print a red line for each tag that did not move.
 *
 * Every probe runs even after a failure: one run's log should name every target
 * whose image did not ship, not just the first.
 */
export async function checkPublishFreshness(
  opts: FreshnessOptions,
): Promise<FreshnessRun> {
  const log = opts.log ?? console.log;
  const logError = opts.logError ?? console.error;
  const skewMs = (opts.skewS ?? DEFAULT_SKEW_S) * 1000;
  const startedMs = opts.started.getTime();
  const readings: TagReading[] = [];

  const targets = [
    ...opts.roles.map((role) => ({
      name: role,
      url: (tag: string) => imageUrl(opts.host, role, tag),
    })),
    ...(opts.layers ?? []).map((layer) => ({
      name: layer,
      url: (tag: string) => layerImageUrl(opts.host, layer, tag),
    })),
  ];
  for (const target of targets) {
    for (const tag of opts.tags) {
      const answer = await readTag(opts.fetchImpl, target.url(tag));
      const classified = classifyTagAnswer(
        answer,
        startedMs,
        skewMs,
        (opts.immutableTags ?? []).includes(tag),
      );
      const reading: TagReading = {
        role: target.name,
        tag,
        answer,
        ...(classified.verdict === "stale" &&
            (opts.unchanged ?? []).includes(target.name)
          ? {
            verdict: "unchanged" as const,
            detail:
              `${classified.detail} — the publish printed this storePath unchanged, so the tag was not rewritten`,
          }
          : classified),
      };
      readings.push(reading);
      log(probeLine(reading));
    }
  }

  const failures = readings.filter(
    (r) =>
      r.verdict !== "moved" &&
      r.verdict !== "already-published" &&
      r.verdict !== "unchanged",
  );
  for (const failure of failures) logError(failureLine(failure));
  const satisfied = readings.length - failures.length;
  log(
    `publish freshness: ${satisfied}/${readings.length} tag(s) satisfied since ${
      new Date(startedMs).toISOString()
    }`,
  );
  return { readings, failures };
}

export function parseArgs(argv: string[]): Options | { error: string } {
  let host = "repo.slopkit.dev";
  let started: Date | null = null;
  let skewS = DEFAULT_SKEW_S;
  const tags: string[] = [];
  const immutableTags: string[] = [];
  const roles: string[] = [];
  const layers: string[] = [];
  const unchanged: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.includes("=")
      ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
      : [arg, undefined];
    const value = (): string | undefined => inline ?? argv[++i];
    if (flag === "--host") {
      const v = value();
      if (!v) return { error: "--host needs a registry host" };
      host = v;
    } else if (flag === "--started") {
      const v = value();
      const at = v ? new Date(v) : new Date(NaN);
      if (!v || Number.isNaN(at.getTime())) {
        return {
          error: `--started needs an ISO timestamp, got ${JSON.stringify(v ?? "")}`,
        };
      }
      started = at;
    } else if (flag === "--skew-s") {
      const n = Number(value());
      if (!Number.isFinite(n) || n < 0) {
        return { error: "--skew-s needs a non-negative number of seconds" };
      }
      skewS = n;
    } else if (flag === "--tag") {
      const v = value();
      if (!v) return { error: "--tag needs a tag" };
      tags.push(v);
    } else if (flag === "--immutable-tag") {
      const v = value();
      if (!v) return { error: "--immutable-tag needs a tag" };
      immutableTags.push(v);
    } else if (flag === "--role") {
      const v = value();
      if (!v) return { error: "--role needs a role name" };
      roles.push(v);
    } else if (flag === "--layer") {
      const v = value();
      if (!v) return { error: "--layer needs a layer name" };
      layers.push(v);
    } else if (flag === "--unchanged") {
      const v = value();
      if (!v) return { error: "--unchanged needs a target name" };
      unchanged.push(v);
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  if (!started) return { error: "--started is required (the pipeline's creation time)" };
  return {
    host,
    // A layer run names its targets and has no roles; a bare run still reads the
    // agents tree.
    roles: roles.length > 0
      ? roles
      : layers.length > 0
      ? []
      : workspaceRoles(),
    layers,
    unchanged,
    tags: tags.length > 0 ? tags : ["latest"],
    immutableTags,
    started,
    skewS,
  };
}

export type RunOptions = {
  args: string[];
  fetchImpl: FetchImpl;
  log?: (line: string) => void;
  logError?: (line: string) => void;
};

export async function run({
  args,
  fetchImpl,
  log = console.log,
  logError = console.error,
}: RunOptions): Promise<number> {
  const options = parseArgs(args);
  if ("error" in options) {
    logError(`assert-publish-freshness: ${options.error}`);
    logError(USAGE);
    return 2;
  }
  if (options.roles.length === 0 && options.layers.length === 0) {
    logError(
      "assert-publish-freshness: no targets — pass --role, --layer, or a directory under agents/ that starts with agency-",
    );
    return 2;
  }
  const targets = [
    ...options.roles.map((role) => `role:${role}`),
    ...options.layers.map((layer) => `layer:${layer}`),
  ];
  log(
    `publish freshness host=${options.host} started=${
      options.started.toISOString()
    } targets=${targets.join(",")} tags=${options.tags.join(",")}`,
  );
  const { failures } = await checkPublishFreshness({
    ...options,
    fetchImpl,
    log,
    logError,
  });
  return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = await run({
    args: process.argv.slice(2),
    fetchImpl: fetch,
  });
}
