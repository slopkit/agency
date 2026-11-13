#!/usr/bin/env node
/**
 * Say which half of a default-branch pipeline its rules skipped, in one line.
 *
 *   GITLAB_TOKEN=… CI_COMMIT_SHA=… CI_COMMIT_BEFORE_SHA=… \
 *     node --experimental-strip-types scripts/report-pipeline-scope.ts
 *
 * A `main` push that touches no `code_changes` path runs no
 * `test-integration-main`, and the resulting green pipeline is
 * indistinguishable from one that decided nothing needed testing.
 * `test-node` runs on every such push (that is why the break this line was
 * written for stayed hidden: its red was one push behind the green), so the
 * line is about the expensive half only. This prints the decision:
 *
 *   scope: source=push from=7289f5b7 to=16644000 files=3 code_paths=0 integration=skipped (no code_changes path in 3 files)
 *
 * It exits 0 whatever the line says. The rules choose not to red on an absent
 * expensive half (`.gitlab-ci.yml`, `test-integration-main`), and a red on
 * every docs merge teaches people to ignore red; the skip becomes legible
 * instead.
 *
 * `integration=unknown (…)` covers every way this check itself can fail — a
 * refused compare, an anchor that moved — so a reader never has to guess which
 * half broke. A missing token or project id prints no line at all: that is the
 * condition `stalled-merges` and `kit:assert-secrets` already catch on `main`,
 * not a second guard for it here.
 */

import { errorMessage } from "../src/errors.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gitlabApiUrl } from "../src/gitlab/env.ts";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 30_000;
// The anchor line, and the one line under it that opened its YAML sequence
// (`changes: &code_changes` / `- src/**/*` in block style, `[` in flow style).
const ANCHOR = /\bchanges:\s*&code_changes\b/;
// A glob never holds a colon-and-space, a rule condition always does; that is
// the whole difference between the last item (`- .gitlab-ci.yml`) and the next
// rule (`- if: $CI_COMMIT_BRANCH == …`).
const NOT_A_GLOB = /:\s/;
// A flow sequence or a block scalar opener under the anchor, never a glob.
const SEQUENCE_OPENER = /^[[|]/;
const ZERO_SHA = /^0+$/;

export type RunOptions = {
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  /** The pipeline checkout's root; its `.gitlab-ci.yml` holds the rules. */
  root: string;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
};

export type ScopeLine = {
  source: string;
  from: string;
  to: string;
  files: number;
  codePaths: number;
  /** `expected`, or the whole `skipped (…)` / `unknown (…)` tail. */
  integration: string;
};

/** `16d1e8c0`, the way GitLab shortens a sha in a trace. */
export function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

export function renderScope(line: ScopeLine): string {
  return `scope: source=${line.source} from=${shortSha(line.from)}` +
    ` to=${shortSha(line.to)} files=${line.files} code_paths=${line.codePaths}` +
    ` integration=${line.integration}`;
}

/**
 * The globs in the `&code_changes` anchor of a `.gitlab-ci.yml`, or null.
 *
 * The rules that run in this pipeline are the file in this pipeline, so the
 * anchor is read from the checkout rather than from the API. Scanning is
 * deliberately narrow: the anchor line, then the `- <glob>` items under it,
 * stopping at the first line that is not one. Anything else —
 * no anchor, no items, an unreadable value — is null, and the line then says
 * `unknown (anchor not found)`; a heuristic that drifts must never claim
 * `expected`.
 */
export function parseCodeChangeGlobs(yaml: string): string[] | null {
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => ANCHOR.test(line));
  if (start < 0) return null;
  const anchorLine = lines[start];
  const indent = anchorLine.length - anchorLine.trimStart().length;
  // Past the anchor key: what sits on its own line, if anything, is the
  // sequence opener (`[`, `|`) and must not be read as the first item.
  const valueStart = anchorLine.indexOf("&code_changes") + "&code_changes".length;
  const afterAnchor = anchorLine.slice(valueStart).trim();
  if (afterAnchor !== "" && !afterAnchor.startsWith("#")) return null;
  let next = start + 1;
  if (SEQUENCE_OPENER.test(lines[next]?.trim() ?? "")) next += 1;

  const globs: string[] = [];
  for (const line of lines.slice(next)) {
    const trimmed = line.trim();
    const lineIndent = line.length - line.trimStart().length;
    if (trimmed === "" || lineIndent <= indent) break;
    const item = /^-\s+(.+)$/.exec(trimmed);
    if (!item) break;
    const value = item[1].replace(/\s+#.*$/, "").trim();
    if (NOT_A_GLOB.test(unquote(value))) break;
    globs.push(unquote(value));
  }
  return globs.length > 0 ? globs : null;
}

function unquote(value: string): string {
  const quotes = [`"`, `'`];
  for (const quote of quotes) {
    if (value.startsWith(quote) && value.endsWith(quote) && value.length > 1) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * One glob against one repo path. A `**` segment crosses `/` (and, followed by
 * another segment, may match zero of them), `*` and `?` stay inside one
 * segment, everything else is literal. No `{a,b}` alternation and no character
 * classes: the anchor contains neither, and a matcher that guesses is worse
 * here than one that does not.
 */
export function matchesGlob(path: string, glob: string): boolean {
  const pathParts = path.split("/");
  const globParts = glob.split("/");

  const walk = (p: number, g: number): boolean => {
    if (g === globParts.length) return p === pathParts.length;
    const segment = globParts[g];
    if (segment === "**") {
      // Zero segments: `src/**/*` has to match `src/index.ts`.
      return walk(p, g + 1) || (p < pathParts.length && walk(p + 1, g));
    }
    return p < pathParts.length && matchSegment(pathParts[p], segment) &&
      walk(p + 1, g + 1);
  };

  return walk(0, 0);
}

function matchSegment(value: string, pattern: string): boolean {
  // Iterative backtracking: `*` is the only construct that needs it. Indices
  // address UTF-16 units on both sides, which is all a segment match needs.
  let vi = 0;
  let pi = 0;
  let starAt = -1;
  let starValue = 0;

  while (vi < value.length) {
    if (pi < pattern.length && pattern[pi] === "*") {
      starAt = pi;
      starValue = vi;
      pi += 1;
      continue;
    }
    if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === value[vi])) {
      vi += 1;
      pi += 1;
      continue;
    }
    if (starAt < 0) return false;
    starValue += 1;
    vi = starValue;
    pi = starAt + 1;
  }
  while (pi < pattern.length && pattern[pi] === "*") pi += 1;
  return pi === pattern.length;
}

export function matchesAnyGlob(path: string, globs: string[]): boolean {
  return globs.some((glob) => matchesGlob(path, glob));
}

/** Either the value, or the message that stopped the read. */
type Read<T> = { ok: true; value: T } | { ok: false; message: string };

/** Every path the compare names, new and old side, or why it could not. */
async function comparedPaths(
  api: string,
  project: string,
  from: string,
  to: string,
  headers: Record<string, string>,
  fetchImpl: FetchImpl,
): Promise<Read<string[]>> {
  const url = `${api}/projects/${encodeURIComponent(project)}` +
    `/repository/compare?from=${encodeURIComponent(from)}` +
    `&to=${encodeURIComponent(to)}&per_page=100`;
  try {
    const res = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { ok: false, message: await failure(res) };
    }
    const body = await res.json() as {
      diffs?: Array<{ new_path?: string; old_path?: string }>;
    };
    const paths = new Set<string>();
    for (const diff of body.diffs ?? []) {
      if (diff.old_path) paths.add(diff.old_path);
      if (diff.new_path) paths.add(diff.new_path);
    }
    return { ok: true, value: [...paths] };
  } catch (error) {
    return { ok: false, message: message(error) };
  }
}

function message(error: unknown): string {
  return errorMessage(error);
}

async function failure(res: Response): Promise<string> {
  const detail = (await res.text().catch(() => "")).trim().split("\n")[0];
  return `${res.status} ${res.statusText}${detail ? ` ${detail}` : ""}`.trim();
}

/**
 * Where the push started from: the before-sha, or the merge base when GitLab
 * sent none (a first push carries 40 zeroes).
 */
async function fromSha(
  api: string,
  project: string,
  env: Record<string, string | undefined>,
  headers: Record<string, string>,
  fetchImpl: FetchImpl,
): Promise<Read<string>> {
  const before = env.CI_COMMIT_BEFORE_SHA?.trim() ?? "";
  if (before && !ZERO_SHA.test(before)) return { ok: true, value: before };

  const branch = env.CI_DEFAULT_BRANCH?.trim() || "main";
  const to = env.CI_COMMIT_SHA?.trim() ?? "";
  const url = `${api}/projects/${encodeURIComponent(project)}` +
    `/repository/merge_base?refs[]=${encodeURIComponent(branch)}` +
    `&refs[]=${encodeURIComponent(to)}`;
  try {
    const res = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, message: await failure(res) };
    const body = await res.json() as { id?: string };
    return body.id
      ? { ok: true, value: body.id }
      : { ok: false, message: "merge base returned no id" };
  } catch (error) {
    return { ok: false, message: message(error) };
  }
}

async function anchorGlobs(root: string): Promise<string[] | null> {
  try {
    return parseCodeChangeGlobs(await readFile(join(root, ".gitlab-ci.yml"), "utf8"));
  } catch {
    return null;
  }
}

/** Print the one line. The project and token are read here, not in a caller. */
export async function main({
  env,
  fetchImpl,
  root,
  log = console.log,
  logError = console.error,
}: RunOptions): Promise<number> {
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback.
  const api = gitlabApiUrl(env, "pipeline");
  const project = env.GITLAB_PROJECT_ID || env.CI_PROJECT_ID || "";
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
  if (!token || !project) {
    logError(
      "report-pipeline-scope: no GITLAB_TOKEN or GITLAB_PROJECT_ID, no line",
    );
    return 0;
  }

  const to = env.CI_COMMIT_SHA?.trim() ?? "";
  const source = env.CI_PIPELINE_SOURCE || "push";
  const headers = { "PRIVATE-TOKEN": token };
  const globs = await anchorGlobs(root);

  const from = await fromSha(api, project, env, headers, fetchImpl);
  if (!from.ok) {
    log(renderScope({
      source,
      from: "00000000",
      to,
      files: 0,
      codePaths: 0,
      integration: `unknown (compare failed: ${from.message})`,
    }));
    return 0;
  }

  const paths = await comparedPaths(api, project, from.value, to, headers, fetchImpl);
  if (!paths.ok) {
    log(renderScope({
      source,
      from: from.value,
      to,
      files: 0,
      codePaths: 0,
      integration: `unknown (compare failed: ${paths.message})`,
    }));
    return 0;
  }

  const files = paths.value.length;
  if (!globs) {
    log(renderScope({
      source,
      from: from.value,
      to,
      files,
      codePaths: 0,
      integration: "unknown (anchor not found)",
    }));
    return 0;
  }

  const codePaths = paths.value.filter((path) => matchesAnyGlob(path, globs))
    .length;
  log(renderScope({
    source,
    from: from.value,
    to,
    files,
    codePaths,
    integration: codePaths > 0
      ? "expected"
      : `skipped (no code_changes path in ${files} file${files === 1 ? "" : "s"})`,
  }));
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main({
    env: process.env,
    fetchImpl: fetch,
    root: process.env.CI_PROJECT_DIR || process.cwd(),
  });
}
