import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runProcess } from "../../util/process.ts";
import { pushLocalMerge, type MergePushInput } from "./merge-push.ts";

let base: string;
let remote: string;
let checkout: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runProcess("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgsign=false", ...args,
  ], cwd);
  if (result.code !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

async function commit(cwd: string, files: Record<string, string>, message: string) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(cwd, path, ".."), { recursive: true });
    await writeFile(join(cwd, path), content);
  }
  await git(cwd, "add", "-A");
  await git(cwd, "commit", "-qm", message);
}

/**
 * `main` and `task` both changed `shared.txt`; `main` also added `new.txt` and
 * changed `clean.txt`. The checkout is a clone on `task`.
 */
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "merge-push-test-"));
  remote = join(base, "remote.git");
  const seed = join(base, "seed");
  checkout = join(base, "checkout");
  await git(base, "init", "-q", "--bare", "-b", "main", remote);
  await git(base, "clone", "-q", remote, seed);
  await git(seed, "checkout", "-qb", "main");
  await commit(seed, { "shared.txt": "one\n", "clean.txt": "a\n", "old.txt": "x\n" }, "base");
  await git(seed, "push", "-q", "origin", "main");
  await git(seed, "checkout", "-qb", "task");
  await commit(seed, { "shared.txt": "task\n", "task.txt": "t\n" }, "task work");
  await git(seed, "push", "-q", "origin", "task");
  await git(seed, "checkout", "-q", "main");
  await commit(seed, { "shared.txt": "main\n", "clean.txt": "b\n", "new.txt": "n\n" }, "main moves");
  await git(seed, "push", "-q", "origin", "main");
  await git(base, "clone", "-q", "-b", "task", remote, checkout);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function input(over: Partial<MergePushInput> = {}): MergePushInput {
  return {
    root: checkout,
    branch: "task",
    destination: async () => ({ target: "main", own: false }),
    commitMessage: "Merge main into task",
    paths: ["shared.txt"],
    removals: [],
    identity: { name: "Elliot", email: "bot@example.com" },
    token: "",
    ...over,
  };
}

/** Start the merge the way a role does; it stops at the conflict. */
async function mergeMain(resolution = "both\n") {
  await git(checkout, "merge", "origin/main").catch(() => "");
  await writeFile(join(checkout, "shared.txt"), resolution);
}

const show = (path: string) => git(remote, "show", `task:${path}`);

async function expectMerged() {
  const main = await git(remote, "rev-parse", "main");
  const parents = (await git(remote, "log", "-1", "--format=%P", "task")).split(" ");
  expect(parents).toHaveLength(2);
  expect(parents[1]).toBe(main);
  expect(await git(remote, "merge-base", "task", "main")).toBe(main);
  return parents;
}

describe("pushLocalMerge", () => {
  it("pushes a merge in progress with both parents and main's other files", async () => {
    const tip = await git(remote, "rev-parse", "task");
    await mergeMain();
    const pushed = await pushLocalMerge(input());
    const [first] = await expectMerged();
    expect(first).toBe(tip);
    expect(pushed?.sha).toBe(await git(remote, "rev-parse", "task"));
    expect(pushed?.merged).toMatch(/^main@[0-9a-f]{8}$/);
    expect(await show("shared.txt")).toBe("both");
    expect(await show("clean.txt")).toBe("b");
    expect(await show("new.txt")).toBe("n");
    expect(await show("task.txt")).toBe("t");
    expect(await git(remote, "log", "-1", "--format=%an <%ae> %cn", "task"))
      .toBe("Elliot <bot@example.com> Elliot");
  });

  it("pushes a merge the role already committed", async () => {
    await mergeMain();
    await git(checkout, "commit", "-qam", "local merge");
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
    expect(await show("shared.txt")).toBe("both");
  });

  it("builds on files an earlier push sent through the API", async () => {
    // The API's commit exists on the host only; the checkout never had it.
    const other = join(base, "other");
    await git(base, "clone", "-q", "-b", "task", remote, other);
    await commit(other, { "api.txt": "api\n" }, "sent through the API");
    await git(other, "push", "-q", "origin", "task");
    await mergeMain();
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
    expect(await show("api.txt")).toBe("api");
  });

  it("carries other named files and removals in the merge commit", async () => {
    await mergeMain();
    await writeFile(join(checkout, "extra.sh"), "#!/bin/sh\n", { mode: 0o755 });
    await pushLocalMerge(input({ paths: ["./shared.txt", "extra.sh"], removals: ["old.txt", "gone.txt"] }));
    await expectMerged();
    expect(await git(remote, "ls-tree", "task", "extra.sh")).toMatch(/^100755 /);
    expect(await git(remote, "ls-tree", "task", "old.txt")).toBe("");
  });

  it("leaves the checkout's index, HEAD and merge as they were", async () => {
    await mergeMain();
    const state = () => Promise.all([
      git(checkout, "status", "--porcelain=v2"),
      git(checkout, "rev-parse", "HEAD", "MERGE_HEAD"),
      readFile(join(checkout, "shared.txt"), "utf8"),
    ]);
    const before = await state();
    await pushLocalMerge(input());
    expect(await state()).toEqual(before);
  });

  it("refuses a conflict the push does not name, and pushes nothing", async () => {
    const tip = await git(remote, "rev-parse", "task");
    await mergeMain();
    await expect(pushLocalMerge(input({ paths: ["task.txt"] }))).rejects.toThrow(/shared\.txt/);
    expect(await git(remote, "rev-parse", "task")).toBe(tip);
  });

  it("refuses a file that still has conflict markers", async () => {
    await git(checkout, "merge", "origin/main").catch(() => "");
    await expect(pushLocalMerge(input())).rejects.toThrow(/conflict markers/);
  });

  it("refuses a directory, which would bring its ignored files", async () => {
    const tip = await git(remote, "rev-parse", "task");
    await mergeMain();
    await mkdir(join(checkout, "src"));
    await writeFile(join(checkout, ".gitignore"), ".env\n");
    await writeFile(join(checkout, "src/.env"), "SECRET=1\n");
    await expect(pushLocalMerge(input({ paths: ["shared.txt", "src"] })))
      .rejects.toThrow(/src is not a file/);
    expect(await git(remote, "rev-parse", "task")).toBe(tip);
  });

  it("removes a conflicted file that is still on disk", async () => {
    await mergeMain();
    await pushLocalMerge(input({ paths: [], removals: ["shared.txt"] }));
    await expectMerged();
    expect(await git(remote, "ls-tree", "task", "shared.txt")).toBe("");
  });

  it("keeps a committed merge of main while the branch itself is being merged", async () => {
    await mergeMain();
    await git(checkout, "commit", "-qam", "local merge");
    const other = join(base, "other");
    await git(base, "clone", "-q", "-b", "task", remote, other);
    await commit(other, { "shared.txt": "task again\n" }, "sent through the API");
    await git(other, "push", "-q", "origin", "task");
    await git(checkout, "fetch", "-q");
    await expect(git(checkout, "merge", "origin/task")).rejects.toThrow();
    await writeFile(join(checkout, "shared.txt"), "all\n");
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
    expect(await show("shared.txt")).toBe("all");
  });

  describe("another branch", () => {
    beforeEach(async () => {
      const seed = join(base, "seed");
      await git(seed, "checkout", "-qb", "docs", "main~1");
      await commit(seed, { "clean.txt": "docs\n" }, "docs work");
      await git(seed, "push", "-q", "origin", "docs");
    });

    it.each([
      ["in progress", false],
      ["committed", true],
    ])("leaves it to the API when the merge was made for task (%s)", async (_, committed) => {
      await mergeMain();
      if (committed) await git(checkout, "commit", "-qam", "local merge");
      expect(await pushLocalMerge(input({ branch: "docs", paths: ["task.txt"] }))).toBeNull();
      expect(await pushLocalMerge(input())).not.toBeNull();
    });
  });

  it("knows its own branch on a detached HEAD", async () => {
    await git(checkout, "checkout", "-q", "--detach");
    await mergeMain();
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
  });

  it.each([
    ["in progress", false],
    ["committed", true],
  ])("pushes a second merge from a detached HEAD (%s)", async (_, committed) => {
    const seed = join(base, "seed");
    // Newer than the work on `task`, so that git names main's commit first
    // when it looks for what both sides share.
    await writeFile(join(seed, "clean.txt"), "later\n");
    const later = await runProcess("git", [
      "-c", "user.name=Test", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "commit", "-qam", "main, an hour later",
    ], seed, {
      env: { ...process.env, GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) + 3600} +0000` },
    });
    expect(later.code).toBe(0);
    await git(seed, "push", "-q", "origin", "main");
    await git(checkout, "fetch", "-q");
    await git(checkout, "checkout", "-q", "--detach");
    await mergeMain();
    await git(checkout, "commit", "-qam", "local merge");
    expect(await pushLocalMerge(input())).not.toBeNull();
    await commit(seed, { "shared.txt": "main again\n" }, "main moves again");
    await git(seed, "push", "-q", "origin", "main");
    await git(checkout, "fetch", "-q");
    await mergeMain("both again\n");
    if (committed) await git(checkout, "commit", "-qam", "second local merge");
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
    expect(await show("shared.txt")).toBe("both again");
  });

  it("takes the session's own branch without any shared work", async () => {
    await git(checkout, "checkout", "-q", "--detach", "origin/main~1");
    await commit(checkout, { "shared.txt": "task\n", "task.txt": "t\n" }, "same work, local");
    await mergeMain();
    expect(await pushLocalMerge(input())).toBeNull();
    const own = async () => ({ target: "main", own: true });
    expect(await pushLocalMerge(input({ destination: own }))).not.toBeNull();
    await expectMerged();
  });

  it("pushes a conflicted symlink, also one that leads nowhere", async () => {
    await git(checkout, "merge", "origin/main").catch(() => "");
    await rm(join(checkout, "shared.txt"));
    await symlink("nowhere", join(checkout, "shared.txt"));
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
    expect(await git(remote, "ls-tree", "task", "shared.txt")).toMatch(/^120000 /);
  });

  it("refuses markers in a file that conflicts only in the checkout", async () => {
    const other = join(base, "other");
    await git(base, "clone", "-q", "-b", "task", remote, other);
    await commit(other, { "shared.txt": "main\n" }, "main's text, sent through the API");
    await git(other, "push", "-q", "origin", "task");
    await git(checkout, "merge", "origin/main").catch(() => "");
    await expect(pushLocalMerge(input())).rejects.toThrow(/conflict markers/);
  });

  it("knows its own branch when the checkout never had the pushed commits", async () => {
    // The role worked from main and sent everything through the API.
    await git(checkout, "checkout", "-qB", "task", "origin/main~1");
    await commit(checkout, { "shared.txt": "task\n", "task.txt": "t\n" }, "same work, local");
    await mergeMain();
    expect(await pushLocalMerge(input())).not.toBeNull();
    await expectMerged();
  });

  it("leaves an ordinary push to the API", async () => {
    await writeFile(join(checkout, "shared.txt"), "edit\n");
    let asked = false;
    const result = await pushLocalMerge(input({
      destination: async () => {
        asked = true;
        return { target: "main", own: true };
      },
    }));
    expect(result).toBeNull();
    expect(asked).toBe(false);
  });

  it("does not merge main into a branch pushed from a checkout of main", async () => {
    await git(checkout, "checkout", "-q", "main");
    expect(await pushLocalMerge(input())).toBeNull();
  });

  it("leaves the push after the merge to the API", async () => {
    await mergeMain();
    await pushLocalMerge(input());
    expect(await pushLocalMerge(input())).toBeNull();
  });

  it("is not a repository: leaves the push to the API", async () => {
    expect(await pushLocalMerge(input({ root: base }))).toBeNull();
  });
});
