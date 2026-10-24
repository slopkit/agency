import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkRequired, REQUIRED, run, USAGE } from "./assert-required-env.ts";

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
  const end = rest.findIndex((l) => /^[^\s#]/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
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

  it("exits 2 from a real subprocess for the usage error", () => {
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
    expect(names.sort()).toEqual([...REQUIRED].sort());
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
    // ...push:deploy's retry list has script_failure, so the guard must be in
    // before_script, where a failure is not retried.
    expect(job).toContain("script_failure");
  });

  it("the guard step chains the component's before_script, then checks", () => {
    const guard = jobBlock(".deploy_guard");
    expect(guard).toMatch(/^\s+before_script:/m);
    // First entry re-enters the component's entrypoint; dropping it would leave
    // podman/kubectl/regctl off PATH for the ship step.
    expect(guard).toContain("ci/gitlab-ci-before.sh");
    expect(guard).toContain("nix flake prefetch");
    // Second entry is the guard itself, and the flag list has a single home.
    expect(guard.indexOf("assert-required-env.ts")).toBeGreaterThan(
      guard.indexOf("ci/gitlab-ci-before.sh"),
    );
    expect(guard).toContain("--require $GUARD_REQUIRED_REFS");
    expect(guard).not.toContain("--require RELAY_GITLAB_TOKEN");
    expect(CI.split("--require $GUARD_REQUIRED_REFS").length - 1).toBe(2);
  });

  it("deploy declares the refs its own variables list hides", () => {
    // A job-level `variables.GITLAB_TOKEN` does not set RELAY_GITLAB_TOKEN from
    // it; deploy.nix happens to accept both. So the two refs that feed that
    // fallback must reach the job under their own names, or the guard inside
    // deploy and kit:assert-secrets disagree about the same pipeline.
    const job = jobBlock("deploy");
    for (const name of ["RELAY_GITLAB_TOKEN", "GITLAB_GROUP_ACCESS_TOKEN"]) {
      expect(REQUIRED as readonly string[]).toContain(name);
      expect(new RegExp(`^\\s+${name}: `, "m").test(job)).toBe(true);
    }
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
    ];
    const unexpected = [...new Set(refs)].filter(
      (r) =>
        !(REQUIRED as readonly string[]).includes(r) &&
        !notYetGuarded.includes(r),
    );
    expect(unexpected).toEqual([]);
  });

  it("steward-review checks today's page after the session", () => {
    const job = jobBlock("steward-review");
    expect(job).toContain("after_script:");
    expect(job).toContain("roles/steward/daily/");
    expect(job).toContain("kit-memory");
  });
});
