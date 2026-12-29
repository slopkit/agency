import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The merge step is what turns "the branch is green" into "the tree that would
 * land is green", so these cases are real git repositories rather than a
 * rewrite of the shell script: the whole value is in what git does with two
 * branches, which a mock would answer with whatever the mock was told.
 *
 * `!204` is the fixture for the third case: each side appended the same block
 * in a different place, git joined both additions without a conflict, and the
 * branch stayed green on a tree that never existed on `main`.
 */

const SCRIPT = new URL("./ci-merge-target.sh", import.meta.url).pathname;
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_NOSYSTEM: "1",
  // A developer's own settings, such as status.branch, change what git prints.
  GIT_CONFIG_GLOBAL: "/dev/null",
};

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: GIT_ENV,
    encoding: "utf8",
    // The bare origin starts empty, and `git clone` says so on stderr.
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** A bare `origin` and a clone of it, with a branch per caller. */
function workspace(): { root: string; origin: string; work: string } {
  const root = mkdtempSync(join(tmpdir(), "ci-merge-target-"));
  created.push(root);
  const origin = join(root, "origin.git");
  git(root, "init", "-q", "--bare", origin);
  const work = join(root, "work");
  git(root, "clone", "-q", origin, work);
  git(work, "checkout", "-q", "-b", "main");
  return { root, origin, work };
}

function commit(dir: string, files: Record<string, string>, message: string): void {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

type Run = { code: number; output: string };

/** Run the step as CI would: on a merge request pipeline for `main`. */
function run(cwd: string, env: Record<string, string> = {}): Run {
  try {
    const output = execFileSync("bash", [SCRIPT], {
      cwd,
      env: {
        ...GIT_ENV,
        CI_PIPELINE_SOURCE: "merge_request_event",
        CI_MERGE_REQUEST_TARGET_BRANCH_NAME: "main",
        ...env,
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, output };
  } catch (error) {
    const failed = error as { status?: number; stdout?: string; stderr?: string };
    return {
      code: failed.status ?? 1,
      output: `${failed.stdout ?? ""}${failed.stderr ?? ""}`,
    };
  }
}

describe("ci-merge-target", () => {
  it("checks the branch tip on a pipeline with no target", () => {
    const { work } = workspace();
    commit(work, { "a.ts": "base\n" }, "base");
    git(work, "push", "-q", "origin", "main");
    commit(work, { "b.ts": "feature\n" }, "feature");
    const head = git(work, "rev-parse", "HEAD");

    const { code, output } = run(work, { CI_PIPELINE_SOURCE: "push" });

    expect(code).toBe(0);
    expect(output).toContain("gate: merge=skipped source=push");
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
    // Nothing merged: an unrelated file on the target must not appear.
    expect(git(work, "status", "--short")).toBe("");
  });

  it("fails when a merge request pipeline has no target branch", () => {
    const { work } = workspace();
    commit(work, { "a.ts": "base\n" }, "base");

    const { code, output } = run(work, { CI_MERGE_REQUEST_TARGET_BRANCH_NAME: "" });

    expect(code).toBe(1);
    expect(output).toContain("no CI_MERGE_REQUEST_TARGET_BRANCH_NAME");
  });

  it("merges the target's commit into the checkout and stages it", () => {
    const { work } = workspace();
    commit(work, { "a.ts": "base\n" }, "base");
    git(work, "push", "-q", "origin", "main");
    git(work, "checkout", "-q", "-b", "feature");
    commit(work, { "feature.ts": "feature\n" }, "feature");
    const head = git(work, "rev-parse", "HEAD");
    git(work, "checkout", "-q", "main");
    commit(work, { "target.ts": "target\n" }, "target");
    git(work, "push", "-q", "origin", "main");
    git(work, "checkout", "-q", "feature");

    const { code, output } = run(work);

    expect(output).toContain("gate: merge=ok target=main");
    expect(code).toBe(0);
    // The target's file is in this tree, staged and not committed.
    expect(git(work, "show", ":target.ts")).toBe("target");
    expect(git(work, "rev-parse", "HEAD")).toBe(head);
  });

  it("keeps a block that both sides added, so the typecheck can see it", () => {
    const { work } = workspace();
    const base = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";
    commit(work, { "shared.ts": base }, "base");
    git(work, "push", "-q", "origin", "main");
    git(work, "checkout", "-q", "-b", "feature");
    commit(
      work,
      { "shared.ts": "one\ntwo\nthree\nfour\nfive\nBLOCK\nsix\nseven\neight\n" },
      "feature adds the block",
    );
    git(work, "checkout", "-q", "main");
    commit(
      work,
      { "shared.ts": "one\ntwo\nthree\nfour\nfive\nsix\nBLOCK\nseven\neight\n" },
      "main adds the block",
    );
    git(work, "push", "-q", "origin", "main");
    git(work, "checkout", "-q", "feature");

    const { code, output } = run(work);

    // Git joins both additions without a conflict — this is the green merge
    // that broke `main`, and the gate now sees the duplicated block.
    expect(code).toBe(0);
    expect(output).toContain("gate: merge=ok");
    expect(git(work, "show", ":shared.ts").match(/BLOCK/g)).toHaveLength(2);
  });

  it("names the conflicting paths and resolves nothing", () => {
    const { work } = workspace();
    commit(work, { "block.ts": "a\n" }, "base");
    git(work, "push", "-q", "origin", "main");
    git(work, "checkout", "-q", "-b", "feature");
    commit(work, { "block.ts": "a\nb\n" }, "feature");
    git(work, "checkout", "-q", "main");
    commit(work, { "block.ts": "a\nc\n" }, "main");
    git(work, "push", "-q", "origin", "main");
    git(work, "checkout", "-q", "feature");

    const { code, output } = run(work);

    expect(code).toBe(1);
    expect(output).toContain("conflicts; no resolution attempted");
    expect(output).toContain("conflict block.ts");
    // Neither side was chosen: the branch is back to its own content.
    expect(readFileSync(join(work, "block.ts"), "utf8")).toBe("a\nb\n");
    expect(git(work, "status", "--short")).toBe("");
  });

  // The only case that clones twice; twelve commits and its own timeout keep a
  // loaded runner from turning the gate that reports flakes into one.
  it("unshallows a shallow checkout before refusing the merge", () => {
    const { root, origin } = workspace();
    const seed = join(root, "seed");
    git(root, "clone", "-q", origin, seed);
    git(seed, "checkout", "-q", "-b", "main");
    let history = "";
    for (let index = 1; index <= 12; index++) {
      history += `line ${index}\n`;
      commit(seed, { "history.ts": history }, `c${index}`);
    }
    git(seed, "push", "-q", "origin", "main");
    git(seed, "checkout", "-q", "-b", "feature", "main~5");
    commit(seed, { "feature.ts": "feature\n" }, "feature");
    git(seed, "push", "-q", "origin", "feature");

    const shallow = join(root, "shallow");
    git(root, "clone", "-q", "--depth", "1", "--branch", "feature", `file://${origin}`, shallow);
    expect(git(shallow, "rev-parse", "--is-shallow-repository")).toBe("true");

    const { code, output } = run(shallow);

    expect(output).toContain("fetching full history");
    expect(output).toContain("gate: merge=ok target=main");
    expect(code).toBe(0);
    expect(git(shallow, "rev-parse", "--is-shallow-repository")).toBe("false");
  }, 30_000);
});
