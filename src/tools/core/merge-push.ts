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
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { withAskpass } from "../../memory/repo.ts";
import { runProcess, type ProcessResult } from "../../util/process.ts";

const NETWORK_TIMEOUT_MS = 180_000;
const CONFLICT_MARKER = /^(<{7}|>{7}) /m;

export type MergePushInput = {
  /** The checkout the role merged in. */
  root: string;
  branch: string;
  /** Read only when the checkout holds an unpushed merge. */
  destination: () => Promise<{
    /** The branch that `branch` is meant to merge into. */
    target: string;
    /** Whether `branch` is the one this session works on. */
    own: boolean;
  }>;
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
  if (result.code !== 0) throw gitError(commandOf(args), result);
  return result.stdout.trim();
}

/** The git command in `args`, past options such as `--literal-pathspecs`. */
function commandOf(args: string[]): string {
  return args.find((arg) => !arg.startsWith("-")) ?? "";
}

function gitError(command: string, result: ProcessResult): Error {
  const said = (result.stderr || result.stdout).trim().slice(-800);
  return new Error(`git ${command} failed (${result.code}): ${said}`);
}

type LocalMerge = {
  /** A commit whose history the checkout has beyond what it was cloned with. */
  commit: string;
  /** The side the merge was made on. */
  into: string;
};

/**
 * The merges the checkout holds and the host may not: each one in progress,
 * and HEAD when a local merge commit was never pushed. Both can be there, when
 * a role committed a merge of `main` and then merged its own branch. Empty for
 * a checkout without a merge of its own, which is the usual push.
 */
async function localMerges(root: string): Promise<LocalMerge[]> {
  const found: LocalMerge[] = [];
  const file = await git(root, ["rev-parse", "--git-path", "MERGE_HEAD"]);
  if (file.code !== 0) return found;
  const heads = await readFile(resolve(root, file.stdout.trim()), "utf8").catch(() => "");
  for (const commit of heads.split("\n").filter(Boolean)) {
    found.push({ commit, into: "HEAD" });
  }
  const merges = await git(root, [
    "rev-list", "--merges", "--max-count=1", "HEAD", "--not", "--remotes=origin",
  ]);
  const last = merges.code === 0 ? merges.stdout.trim() : "";
  if (last) found.push({ commit: "HEAD", into: `${last}^1` });
  return found;
}

async function isAncestor(root: string, commit: string, of: string): Promise<boolean> {
  const result = await git(root, ["merge-base", "--is-ancestor", commit, of]);
  if (result.code > 1) throw gitError("merge-base", result);
  return result.code === 0;
}

async function mergeBase(root: string, a: string, b: string): Promise<string | null> {
  const result = await git(root, ["merge-base", a, b]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/**
 * Whether a merge made on `into` belongs to `branch`, when that is not the
 * session's own branch. A role can push one file to another branch, and that
 * must not bring `main` along. The checkout may be on a detached HEAD, and may
 * lack commits it sent through the API, so either the branch name or shared
 * work will do.
 */
async function madeFor(
  input: MergePushInput,
  into: string,
  tip: string,
  target: string,
): Promise<boolean> {
  const { root, branch } = input;
  const current = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current.code === 0 && current.stdout.trim() === branch) return true;
  // All of them: after a first merge was pushed, the two sides share both the
  // old work and the old target commit, and git may name either one first.
  const shared = await git(root, ["merge-base", "--all", into, tip]);
  for (const commit of shared.stdout.split("\n").filter(Boolean)) {
    if (!(await isAncestor(root, commit, target))) return true;
  }
  return false;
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
  const merges = await localMerges(root);
  if (merges.length === 0) return null;

  const { target, own } = await input.destination();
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
  const targetRef = `refs/remotes/origin/${target}`;
  // The newest commit of the target branch that was merged here and that
  // `branch` lacks.
  let merged: string | null = null;
  for (const { commit, into } of merges) {
    const base = await mergeBase(root, commit, targetRef);
    if (!base || await isAncestor(root, base, tip)) continue;
    if (!own && !(await madeFor(input, into, tip, targetRef))) continue;
    if (!merged || await isAncestor(root, merged, base)) merged = base;
  }
  if (!merged) return null;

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
  const links = new Set<string>();
  for (const path of input.paths) {
    // `git add` would take a directory whole, ignored files such as `.env` too.
    const entry = await lstat(join(root, path));
    if (!entry.isFile() && !entry.isSymbolicLink()) {
      throw new Error(`${path} is not a file. Name each file in \`paths\`.`);
    }
    if (entry.isSymbolicLink()) links.add(posix.normalize(path));
  }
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
  // The checkout can conflict where the branch does not, when the branch got
  // the target's text through the API.
  const unmerged = await gitOk(root, ["diff", "--name-only", "--diff-filter=U", "-z", "--no-relative"]);
  const conflicted = new Set([...conflicts, ...unmerged.split("\0")]);
  for (const path of paths) {
    if (!conflicted.has(path) || links.has(path)) continue;
    if (CONFLICT_MARKER.test(await readFile(join(root, path), "utf8"))) {
      throw new Error(`${path} still has conflict markers. Resolve it, then push again.`);
    }
  }

  const scratch = await mkdtemp(join(tmpdir(), "merge-push-"));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    await gitOk(root, ["read-tree", tree], index);
    if (removals.length > 0) {
      // Forced: git would compare the scratch index with the role's own files.
      await gitOk(root, [
        "--literal-pathspecs", "rm", "--cached", "--force", "--quiet", "--ignore-unmatch",
        "--", ...removals,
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
