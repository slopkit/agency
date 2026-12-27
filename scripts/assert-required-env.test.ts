import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ANY_OF,
  anyOfToken,
  checkRequired,
  REQUIRED,
  run,
  USAGE,
} from "./assert-required-env.ts";

const CI = readFileSync(new URL("../.gitlab-ci.yml", import.meta.url), "utf8");
const DEPLOY_NIX = readFileSync(
  new URL("../deploy.nix", import.meta.url),
  "utf8",
);

/** Body of a top-level job block, from its key to the next line at column 0. */
function jobBlock(name: string): string {
  const lines = CI.split("\n");
  const start = lines.findIndex((l) => l === `${name}:`);
  if (start < 0) throw new Error(`job ${name} not found`);
  const rest = lines.slice(start + 1);
  // A job ends at the next line that starts in column 0 — a new top-level key
  // or a comment *at that column*. An indented comment still belongs to the job.
  const end = rest.findIndex((l) => /^[^\s#]/.test(l) || l.startsWith("#"));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

/** The folded GUARD_REQUIRED_REFS value, as one space-separated line. */
function guardList(): string {
  const lines = CI.split("\n");
  const at = lines.findIndex((l) => l.trim() === "GUARD_REQUIRED_REFS: >-");
  if (at < 0) throw new Error("GUARD_REQUIRED_REFS not found");
  const indent = (lines[at + 1] ?? "").match(/^\s*/)![0].length;
  const names: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.trim() || !line.startsWith(" ".repeat(indent))) break;
    if (line.trim().startsWith("#")) continue;
    names.push(...line.trim().split(/\s+/));
  }
  return names.join(" ");
}

/**
 * One script item from a job body, folded the way YAML folds a plain scalar:
 * the "- " line plus every more-indented continuation, joined by spaces.
 */
function scriptItem(job: string): string {
  const rows = job.split("\n");
  const at = rows.findIndex((l) =>
    /^\s+- node --experimental-strip-types/.test(l)
  );
  if (at < 0) throw new Error("no guard item");
  const indent = rows[at].match(/^\s*/)![0].length;
  const parts = [rows[at].trim().replace(/^- /, "")];
  for (const row of rows.slice(at + 1)) {
    if (!row.trim()) break;
    if (row.match(/^\s*/)![0].length <= indent) break;
    parts.push(row.trim());
  }
  return parts.join(" ");
}

/** Shell-ish tokeniser: whitespace splits, double quotes group. */
function tokenise(command: string): string[] {
  return command.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
}

function capture(argv: string[], env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...a: unknown[]) => {
    out.push(a.join(" "));
  };
  console.error = (...a: unknown[]) => {
    err.push(a.join(" "));
  };
  try {
    return { code: run(argv, env), out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe("assert-required-env", () => {
  it("names the absent ref and exits 1 without leaking the value", () => {
    const value = "glpat-verysecret-value";
    const { code, out } = capture(
      ["--require", "RELAY_GITLAB_TOKEN", "--require", "KIT_TOKEN_OPERATOR"],
      { RELAY_GITLAB_TOKEN: value, FLUE_DATABASE_URL: "postgres://x" },
    );
    expect(code).toBe(1);
    expect(out).toContain("MISSING KIT_TOKEN_OPERATOR");
    expect(out).not.toContain("MISSING RELAY_GITLAB_TOKEN");
    expect(out).toContain("missing=1 required=2");
    expect(out).not.toContain(value);
    expect(out).not.toContain("glpat");
    expect(out).not.toContain(String(value.length));
  });

  it("treats an empty string as absent", () => {
    const result = checkRequired(["--require=KIT_TOKEN_STEWARD"], {
      KIT_TOKEN_STEWARD: "",
    });
    expect(result).toEqual({
      kind: "checked",
      missing: ["KIT_TOKEN_STEWARD"],
      required: 1,
    });
  });

  it("errors with usage when no --require is given", () => {
    const { code, err } = capture([], {});
    expect(code).toBe(2);
    expect(err).toContain(USAGE);
  });

  it("errors instead of passing on an empty or newline-widened name", () => {
    // An empty name splits to [""] and a vacuous every() would accept it.
    expect(capture(["--require", ""], {}).code).toBe(2);
    expect(capture(["--require", "   "], {}).code).toBe(2);
    expect(capture(["--require", "A_B\nC_D"], {}).code).toBe(2);
  });

  it("exits 2 for an unknown flag", () => {
    expect(capture(["--require", "A_B", "--verbose"], {}).code).toBe(2);
    expect(capture(["--require", "lower_case"], {}).code).toBe(2);
  });

  it("exits 0 and sorts names when everything is present", () => {
    const env = Object.fromEntries(REQUIRED.map((n) => [n, "x"]));
    const argv = REQUIRED.flatMap((n) => ["--require", n]);
    const { code, out } = capture(argv, env);
    expect(code).toBe(0);
    expect(out).toBe(`ok required=${REQUIRED.length}`);
  });

  // A real node subprocess, so the 5s default is a coin flip on a loaded
  // shared runner; this one gets its own budget.
  it("exits 2 from a real subprocess for the usage error", { timeout: 30_000 }, () => {
    const res = spawnSync(
      process.execPath,
      ["--experimental-strip-types", "scripts/assert-required-env.ts"],
      { cwd: new URL("..", import.meta.url), encoding: "utf8" },
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain(USAGE);
  });
});

describe(".gitlab-ci.yml guards", () => {
  it("kit:assert-secrets is a named maintenance job with no dependencies", () => {
    const job = jobBlock("kit:assert-secrets");
    expect(job).toContain("stage: maintenance");
    expect(job).toContain("needs: []");
    expect(job).toContain("scripts/assert-required-env.ts");
  });

  it("GUARD_REQUIRED_REFS matches the exported requirement list", () => {
    const lines = CI.split("\n");
    const at = lines.findIndex((l) => l.trim() === "GUARD_REQUIRED_REFS: >-");
    expect(at).toBeGreaterThan(-1);
    // A folded scalar: indented continuation lines, blank line terminated.
    const indent = (lines[at + 1] ?? "").match(/^\s*/)![0].length;
    expect(indent).toBeGreaterThan(0);
    const names: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (!line.trim() || !line.startsWith(" ".repeat(indent))) break;
      if (line.trim().startsWith("#")) continue;
      names.push(...line.trim().split(/\s+/));
    }
    expect(names.sort()).toEqual(
      [...REQUIRED, ...ANY_OF.map(anyOfToken)].sort(),
    );
  });

  it("the guard job receives every ref by the name deploy reads", () => {
    const job = jobBlock("kit:assert-secrets");
    for (const name of REQUIRED) {
      expect(new RegExp(`^\\s+${name}: `, "m").test(job)).toBe(true);
    }
  });

  it("deploy keeps the component's ship and its setup, and adds the guard", () => {
    const job = jobBlock("deploy");
    // Both keys are replaced, not merged, by GitLab: a guard put in `script`
    // would drop `bash ci/run-deploy.sh` and the job would go green without
    // shipping; one put in `before_script` would drop the Push clone.
    expect(job).toMatch(/^\s+extends:\s*$/m);
    expect(job).toContain("- .push:deploy");
    expect(job).toContain("- .deploy_guard");
    expect(job).not.toMatch(/^\s+script:/m);
    expect(job).not.toMatch(/^\s+before_script:/m);
  });

  it("the guard step reuses the component's setup, then checks", () => {
    const guard = jobBlock(".deploy_guard");
    expect(guard).toMatch(/^\s+before_script:/m);
    // A copy of the component's before_script drifts on the next push bump and
    // silently drops its `export PUSH_CLONE_DIR`s, which the ship step needs.
    expect(guard).toContain("- !reference [.push:ci-before, before_script]");
    expect(guard).not.toContain("gitlab-ci-before.sh");
    // The guard is the last entry, so the setup has already run.
    const entries = guard.split("\n").filter((l) => /^\s+- /.test(l));
    expect(entries.at(-1)?.trim()).toBe(
      '- node --experimental-strip-types scripts/assert-required-env.ts --require "$GUARD_REQUIRED_REFS"',
    );
  });

  it("the guard step leaves PUSH_CLONE_DIR live for the ship step", () => {
    // Every before_script item runs in the same shell, so the component's
    // `export PUSH_CLONE_DIR` reaches .push:deploy's script — but only if we
    // take its before_script as a reference. A copy that runs it through
    // prefix assignments (`VAR=x . file`) drops the export and the ship step
    // runs ".push/ci/run-deploy.sh", which does not exist.
    const guard = jobBlock(".deploy_guard");
    expect(guard).toContain("!reference [.push:ci-before, before_script]");
    expect(guard).not.toMatch(/PUSH_CLONE_DIR=\S+ \.\s/);
    expect(guard).not.toContain("export PUSH_CLONE_DIR");
  });

  it("both guard invocations quote the list so the shell keeps it one arg", () => {
    // Unquoted, `--require $GUARD_REQUIRED_REFS` word-splits: the shell hands
    // over seven args and every one after the first is "unknown argument",
    // exit 2, forever. This is the assertion that would have caught it.
    expect(CI.split('--require "$GUARD_REQUIRED_REFS"').length - 1).toBe(2);
    expect(CI).not.toMatch(/--require \$GUARD_REQUIRED_REFS/);
    for (const name of ["kit:assert-secrets", ".deploy_guard"]) {
      expect(jobBlock(name)).toContain('--require "$GUARD_REQUIRED_REFS"');
    }
  });

  it("runs the argv each guard job builds, with every ref set", () => {
    // The regression this guards: `--require $GUARD_REQUIRED_REFS` unquoted
    // hands the script seven args, and all but the first are "unknown
    // argument" — exit 2, red on every pipeline, forever. So: rebuild the
    // command from the YAML, tokenise it like the shell does (the quotes are
    // what keep the list together), substitute the variable, and run it.
    const list = guardList();
    expect(list.split(" ").sort()).toEqual(
      [...REQUIRED, ...ANY_OF.map(anyOfToken)].sort(),
    );

    for (const name of ["kit:assert-secrets", ".deploy_guard"]) {
      // Substitute *before* tokenising, the way the shell does: it expands the
      // variable, then splits on whitespace unless the value is quoted. A
      // quoted token stays one argument; an unquoted one becomes seven and
      // every one after the first is an "unknown argument".
      const tokens = tokenise(
        scriptItem(jobBlock(name)).replace(/\$GUARD_REQUIRED_REFS/, list),
      ).map((t) => t.replace(/^"|"$/g, ""));
      // "node", "--experimental-strip-types", the script path, then flags.
      const argv = tokens
        .slice(2)
        .filter((t) => !t.endsWith("assert-required-env.ts"));

      // Every name behind an any-of group is set, the way CI would provide
      // both spellings.
      const env = Object.fromEntries(
        list.split(" ").flatMap((n) => n.split("|")).map((n) => [n, "set"]),
      );
      const { code, out } = capture(argv, env);
      expect(out, name).not.toContain("unknown argument");
      expect(code, `${name}: ${JSON.stringify(argv)} -> ${out}`).toBe(0);
    }
  });

  it("no job declares the same key twice", () => {
    // YAML keeps the last duplicate and drops the rest silently. A second
    // `extends:` on deploy would drop .deploy_guard and the guard would stop
    // running without any job going red — exactly the failure this task is
    // about.
    const lines = CI.split("\n");
    let job = "";
    const seen = new Map<string, Set<string>>();
    const dupes: string[] = [];
    for (const line of lines) {
      const top = line.match(/^(\S[^#]*):$/);
      if (top) {
        job = top[1];
        seen.set(job, new Set());
        continue;
      }
      const key = line.match(/^ {2}([A-Za-z_.][\w.-]*):/);
      if (!key || !job) continue;
      const set = seen.get(job)!;
      if (set.has(key[1])) dupes.push(`${job}.${key[1]}`);
      set.add(key[1]);
    }
    expect(dupes).toEqual([]);
  });

  it("deploy declares the refs its own variables list hides", () => {
    // A job-level `variables.GITLAB_TOKEN` does not set RELAY_GITLAB_TOKEN from
    // it; deploy.nix happens to accept both. So the two refs that feed that
    // fallback must reach the job under their own names, or the guard inside
    // deploy and kit:assert-secrets disagree about the same pipeline.
    const job = jobBlock("deploy");
    for (const name of ["RELAY_GITLAB_TOKEN", "GITLAB_GROUP_ACCESS_TOKEN"]) {
      // Either name satisfies the guard, but the job must expose both so the
      // guard can see whichever one the project actually has.
      expect(ANY_OF.flat()).toContain(name);
      expect(new RegExp(`^\\s+${name}: `, "m").test(job)).toBe(true);
    }
  });

  it("lets either token satisfy the guard", () => {
    const group = anyOfToken(ANY_OF[0]);
    const withGroupOnly = checkRequired(["--require", group], {
      GITLAB_GROUP_ACCESS_TOKEN: "set",
    });
    expect(withGroupOnly).toEqual({
      kind: "checked",
      missing: [],
      required: 1,
    });

    const withNeither = checkRequired(["--require", group], {});
    expect(withNeither).toEqual({
      kind: "checked",
      missing: [group],
      required: 1,
    });
  });

  it("covers every ref deploy.nix reads from variables", () => {
    const refs = [...DEPLOY_NIX.matchAll(/variables\.([A-Z][A-Z0-9_]*)/g)].map(
      (m) => m[1],
    );
    // Refs still waiting for their guard entry. Each joins
    // GUARD_REQUIRED_REFS when its consumer needs a proven-present check, so a
    // brand-new ref here is a deliberate edit rather than a silent omission.
    const notYetGuarded = [
      "CI_COMMIT_SHA",
      "KIT_TOKEN_SCAFFOLDER",
      "KIT_TOKEN_PLANNER",
      "KIT_TOKEN_DEVELOPER",
      "KIT_TOKEN_REVIEWER",
      "KIT_TOKEN_TESTER",
      "KIT_TOKEN_DOCUMENTER",
      "KIT_TOKEN_GUARDIAN",
      "KIT_TOKEN_JANITOR",
      // Forwarded to the operator session, but a missing one only disables
      // web_search, so it is not a deploy-blocking ref.
      "BRAVE_API_KEY",
      // Forwarded to every session; a missing one only stops page publishing.
      "GAWK_PUSH_TOKEN",
      // The memory backend flag; unset is a valid answer (built-in memory).
      "KIT_MEMORY_LAYER_GROUPS",
      // The tiered memory project list; unset keeps every session on the flat wiki.
      "KIT_MEMORY_TIERED_PROJECTS",
      // The indexer check-enforcement list; unset keeps every project in dry run.
      "KIT_INDEXER_ENFORCED_PROJECTS",
      // SlopKit feedback: the opted-in projects and the Mob key. Unset only
      // turns feedback off.
      "KIT_FEEDBACK_PROJECTS",
      "MOB_API_KEY",
      // The memory-ask token; unset only leaves `ask` unmounted.
      "MEM_ASK_TOKEN",
      // The relay scheduler switch; unset (every review app) starts no daily role.
      "KIT_RELAY_SCHEDULER",
      // The oracle token; unset only leaves the docs' `ask` unmounted.
      "SMARTASS_TOKEN",
      // Rig child tokens: unset keeps that role on RIG_RUNTIME_TOKEN, which is
      // the per-role switch and the rollback (docs/rig-child-tokens.md).
      "RIG_TOKEN_SCAFFOLDER",
      "RIG_TOKEN_PLANNER",
      "RIG_TOKEN_DEVELOPER",
      "RIG_TOKEN_REVIEWER",
      "RIG_TOKEN_TESTER",
      "RIG_TOKEN_DOCUMENTER",
      "RIG_TOKEN_GUARDIAN",
      "RIG_TOKEN_JANITOR",
      "RIG_TOKEN_STEWARD",
      "RIG_TOKEN_OPERATOR",
      "RIG_TOKEN_INDEXER",
    ];
    const coveredByAnyOf: readonly string[] = ANY_OF.flat();
    const unexpected = [...new Set(refs)].filter(
      (r) =>
        !(REQUIRED as readonly string[]).includes(r) &&
        !coveredByAnyOf.includes(r) &&
        !notYetGuarded.includes(r),
    );
    expect(unexpected).toEqual([]);
  });

  it("proves today's page in a job, not in an after_script that cannot fail", () => {
    // The guard moved to `steward-page`; its own case lives in
    // src/ci/steward-job.test.ts.
    expect(jobBlock("steward-review")).not.toContain("after_script:");
    expect(CI).toContain("scripts/assert-steward-page.ts");
  });
});
