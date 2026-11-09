#!/usr/bin/env node
/**
 * Fail when a CI variable a deploy needs is absent.
 *
 *   node --experimental-strip-types scripts/assert-required-env.ts \
 *     --require "RELAY_GITLAB_TOKEN KIT_WEBHOOK_TOKEN …"
 *
 * CI passes one space-separated list (`--require $GUARD_REQUIRED_REFS`);
 * repeating `--require NAME` works too.
 *
 * Exit codes: 0 every required ref is set, 1 at least one is missing,
 * 2 the guard itself is misconfigured (no `--require`, unknown flag, bad name).
 *
 * "Absent" means unset or empty: an unset CI variable reaches the job as an
 * empty string, so a `variables.X or ""` fallback would otherwise look
 * satisfied. Never print a value, a length, or a prefix of one — only names.
 */

/**
 * Refs the deploy actually reads — the same set as `GUARD_REQUIRED_REFS` in
 * .gitlab-ci.yml, which supplies the flags in both guard invocations.
 * `assert-required-env.test.ts` fails when the two lists drift.
 */
export const REQUIRED = [
  "RIG_RUNTIME_TOKEN",
  "KIT_WEBHOOK_TOKEN",
  // deploy.nix composes FLUE_DATABASE_URL for the cluster from these parts: the
  // group's FLUE_DATABASE_URL points at discworld's kubectl-postgres-tunnel.
  "FLUE_PG_USER",
  "FLUE_PG_PASSWORD",
  "FLUE_PG_DATABASE",
  "KIT_TOKEN_OPERATOR",
  "KIT_TOKEN_STEWARD",
  "KIT_TOKEN_JANITOR",
  "KIT_CONSOLE_OAUTH_CLIENT_ID",
  "KIT_CONSOLE_OAUTH_CLIENT_SECRET",
  "KIT_CONSOLE_SECRET",
  "RELAY_PUBLIC_ORIGIN",
  "DEEPSEEK_API_KEY",
] as const;

/**
 * Groups where any one name is enough.
 *
 * `deploy.nix` reads `RELAY_GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN`, but the
 * guard used to demand both, which made the fallback unreachable: a stale,
 * unusable project variable always won over a working group token. Write the
 * alternatives into one `--require` token with `|`.
 */
export const ANY_OF = [
  ["RELAY_GITLAB_TOKEN", "GITLAB_GROUP_ACCESS_TOKEN"],
] as const;

/** How a group is spelled in the CI list and in a MISSING line. */
export function anyOfToken(group: readonly string[]): string {
  return group.join("|");
}

const NAME_SHAPE = /^[A-Z][A-Z0-9_]*$/;

export const USAGE =
  "usage: assert-required-env.ts --require NAME [--require NAME …]";

export type GuardResult =
  | { kind: "usage"; message: string }
  | { kind: "checked"; missing: string[]; required: number };

export function parseRequireArgs(argv: string[]): string[] | { error: string } {
  const names: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    // `--require "A B C"` (one CI variable) and `--require A --require B` are
    // both accepted; whitespace is the only separator either way.
    const arg = argv[i];
    let name: string | undefined;
    if (arg === "--require") {
      name = argv[++i];
      if (name === undefined) return { error: "--require needs a name" };
    } else if (arg.startsWith("--require=")) {
      name = arg.slice("--require=".length);
    } else {
      return { error: `unknown argument: ${arg}` };
    }
    // Space-separated only. A newline is rejected on purpose: a CI variable
    // edited across lines comes back as a usage error naming the bad value's
    // shape (never its content), which is louder than silently reading a name
    // nobody meant. The list constant is the one source of truth, so a broken
    // copy is caught in review, not at 02:00.
    const parts = name.trim().split(" ").filter(Boolean);
    for (const part of parts) {
      const alternatives = part.split("|").filter(Boolean);
      if (
        !alternatives.length || !alternatives.every((n) => NAME_SHAPE.test(n))
      ) {
        return { error: `invalid variable name: ${JSON.stringify(name)}` };
      }
    }
    names.push(...parts);
  }
  if (!names.length) return { error: "at least one --require NAME is needed" };
  return names;
}

/** Pure: argv + env in, a result the CLI turns into an exit code. */
export function checkRequired(
  argv: string[],
  env: Record<string, string | undefined>,
): GuardResult {
  const parsed = parseRequireArgs(argv);
  if (!Array.isArray(parsed)) return { kind: "usage", message: parsed.error };

  const present = new Set(parsed);
  const missing: string[] = [];
  let required = 0;
  for (const name of [...present].sort()) {
    required += 1;
    // Shape already validated for every name that got here.
    const alternatives = name.split("|");
    if (alternatives.length === 1) {
      if (!env[name]) missing.push(name);
      continue;
    }
    // One of the group is enough; report the group as a single MISSING line.
    if (!alternatives.some((candidate) => env[candidate])) {
      missing.push(name);
    }
  }
  return { kind: "checked", missing, required };
}

export function run(
  argv: string[],
  env: Record<string, string | undefined>,
): number {
  const result = checkRequired(argv, env);
  if (result.kind === "usage") {
    console.error(`assert-required-env: ${result.message}`);
    console.error(USAGE);
    return 2;
  }
  for (const name of result.missing) console.log(`MISSING ${name}`);
  if (result.missing.length) {
    console.log(
      `missing=${result.missing.length} required=${result.required}`,
    );
    return 1;
  }
  console.log(`ok required=${result.required}`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = run(process.argv.slice(2), process.env);
}
