/**
 * Pushing a merge of the target branch.
 *
 * The forge's file API makes ordinary commits only. A role that merged `main`
 * in its checkout and pushed the resolved files that way lost the link to
 * `main`: the files were right, but the host still saw the old merge base and
 * went on reporting a conflict (slopkit/roast!43 and !52). So a merge the
 * branch does not have yet is written as a commit with two parents and pushed
 * with git.
 *
 * The session's index, worktree and HEAD are not touched.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { withAskpass } from "../../memory/repo.ts";
import { runProcess, type ProcessResult } from "../../util/process.ts";

const NETWORK_TIMEOUT_MS = 180_000;
const CONFLICT_MARKER = /^(<{7}|>{7}) /m;

export type MergePushInput = {
  /** The checkout the role merged in. */
  root: string;
  branch: string;
  /** Read only when the checkout holds an unpushed merge. */
  targetBranch: () => Promise<string>;
  commitMessage: string;
  paths: readonly string[];
  removals: readonly string[];
  identity: { name: string; email: string };
  token: string;
  gitUser?: string;
};

export type MergePush = {
  sha: string;
  /** What was merged, as `<target>@<sha>`. */
  merged: string;
};

async function git(
  root: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<ProcessResult> {
  return await runProcess("git", args, root, {
    timeoutMs: NETWORK_TIMEOUT_MS,
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
}

/** Run git and return its output, or throw with what git said. */
async function gitOk(
  root: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const result = await git(root, args, env);
  if (result.code !== 0) throw gitError(args[0]!, result);
  return result.stdout.trim();
}

function gitError(command: string, result: ProcessResult): Error {
  const said = (result.stderr || result.stdout).trim().slice(-800);
  return new Error(`git ${command} failed (${result.code}): ${said}`);
}

/**
 * The commit whose history the checkout holds beyond what it was cloned with:
 * a merge in progress, or HEAD when a local merge commit was never pushed.
 * Null for a checkout without a merge of its own, which is the usual push.
 */
async function locallyMerged(root: string): Promise<string | null> {
  const inProgress = await git(root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
  if (inProgress.code === 0) return inProgress.stdout.trim();
  const merges = await git(root, [
    "rev-list", "--merges", "--max-count=1", "HEAD", "--not", "--remotes=origin",
  ]);
  return merges.code === 0 && merges.stdout.trim() ? "HEAD" : null;
}

/**
 * Push `paths` and `removals` on top of a merge of the target branch, when the
 * checkout holds one that `branch` lacks. Returns null when there is none, and
 * the caller makes an ordinary commit.
 */
export async function pushLocalMerge(
  input: MergePushInput,
): Promise<MergePush | null> {
  const { root, branch } = input;
  const source = await locallyMerged(root);
  if (!source) return null;

  const target = await input.targetBranch();
  const network = async (args: string[]): Promise<void> => {
    const result = await withAskpass(
      root,
      input.token || undefined,
      (gitArgs, cwd, env) => git(cwd, gitArgs, env),
      args,
      input.gitUser,
    );
    if (result.code !== 0) throw gitError(args[0]!, result);
  };
  await network([
    "fetch", "--quiet", "--no-tags", "origin",
    `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    `+refs/heads/${target}:refs/remotes/origin/${target}`,
  ]);
  const tip = await gitOk(root, ["rev-parse", `refs/remotes/origin/${branch}`]);
  const base = await git(root, ["merge-base", source, `refs/remotes/origin/${target}`]);
  if (base.code !== 0) return null;
  const merged = base.stdout.trim();
  const known = await git(root, ["merge-base", "--is-ancestor", merged, tip]);
  if (known.code === 0) return null;
  if (known.code !== 1) throw gitError("merge-base", known);

  const tree = await mergedTree(input, tip, merged);
  const { name, email } = input.identity;
  const sha = await gitOk(
    root,
    ["commit-tree", tree, "-p", tip, "-p", merged, "-m", input.commitMessage],
    {
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    },
  );
  // Never forced: a branch that moved since the fetch refuses the push.
  await network(["push", "--quiet", "--no-verify", "origin", `${sha}:refs/heads/${branch}`]);
  return { sha, merged: `${target}@${merged.slice(0, 8)}` };
}

/** The merge of `tip` and `merged`, with the role's own files on top. */
async function mergedTree(
  input: MergePushInput,
  tip: string,
  merged: string,
): Promise<string> {
  const { root } = input;
  const paths = input.paths.map((path) => posix.normalize(path));
  const removals = input.removals.map((path) => posix.normalize(path));
  const merge = await git(root, [
    "merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", tip, merged,
  ]);
  // 1 is a merge with conflicts; anything above is git failing.
  if (merge.code > 1) throw gitError("merge-tree", merge);
  const [tree = "", ...conflicts] = merge.stdout.split("\0").filter(Boolean);
  const listed = new Set([...paths, ...removals]);
  const missing = conflicts.filter((path) => !listed.has(path));
  if (missing.length > 0) {
    throw new Error(
      `The merge conflicts in files this push does not name: ${missing.join(", ")}. ` +
        "Resolve each one and add it to `paths`, or to `removals` when it should be gone.",
    );
  }
  for (const path of conflicts.filter((conflict) => paths.includes(conflict))) {
    if (CONFLICT_MARKER.test(await readFile(join(root, path), "utf8"))) {
      throw new Error(`${path} still has conflict markers. Resolve it, then push again.`);
    }
  }

  const scratch = await mkdtemp(join(tmpdir(), "merge-push-"));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    await gitOk(root, ["read-tree", tree], index);
    if (removals.length > 0) {
      await gitOk(root, [
        "--literal-pathspecs", "rm", "--cached", "--quiet", "--ignore-unmatch", "--", ...removals,
      ], index);
    }
    if (paths.length > 0) {
      await gitOk(root, ["--literal-pathspecs", "add", "--force", "--", ...paths], index);
    }
    return await gitOk(root, ["write-tree"], index);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
