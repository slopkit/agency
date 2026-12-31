/**
 * Flue-free tool bodies for the GitLab actions.
 *
 * These are the implementations; `src/tools/gitlab-actions.ts` keeps the
 * `defineTool` wrappers and delegates here. Nothing in this file (or its
 * import graph) may reach `@flue/runtime` — see `no-flue.test.ts`.
 *
 * Durability is injected: `step` is Flue's replay runner in the Flue path and
 * `noStep` in the OpenCode path. Keep the `step` parameter last.
 */
import { withRoleMarker } from "../../forge/note-role.ts";
import { judgeRunFromForge } from "../../forge/ci-failure.ts";
import { errorMessage } from "../../errors.ts";
import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { undraftTitle } from "../../gitlab/client.ts";
import { guardianLaneHolder } from "../../gitlab/guardian-lane.ts";
import {
  janitorMrSince,
  janitorPlanBranch,
  openJanitorLaneMr,
  toJanitorLaneMr,
  type JanitorLane,
} from "../../gitlab/janitor-lane.ts";
import {
  docsMergeReady,
  HUMAN,
  KIT,
  STATUS,
  parseMrStatus,
} from "../../gitlab/labels.ts";
import { clearLiveWorkLabelsAfterMerge } from "../../gitlab/merged-labels.ts";
import { agencySessionUrl, withSessionFooter } from "../../runtime/session.ts";
import {
  parseFrontmatter,
  serializeFrontmatter,
} from "../../sync/frontmatter.ts";
import { utcDay } from "../../util/day.ts";
import { forgeKindFromEnv, forgeTokenFromEnv } from "../../forge/from-env.ts";
import { memoryCommitIdentity } from "../../memory/repo.ts";
import { assertAllowed } from "./acl.ts";
import { pushLocalMerge } from "./merge-push.ts";
import { projectRoot } from "./project-root.ts";
import type { StepRunner } from "../step.ts";
import { linksOf } from "./links.ts";
import type { ToolContext } from "../types.ts";

/** Reject a path the commits API would resolve outside the repository. */
function repoPath(value: string): string {
  const path = value.trim();
  if (!path) throw new Error("Empty path");
  if (isAbsolute(path)) {
    throw new Error(`Path must be repo-relative, not absolute: ${path}`);
  }
  if (path.split(/[\\/]+/).includes("..")) {
    throw new Error(`Path escapes the repository: ${path}`);
  }
  return path;
}


/**
 * An agent note as posted: the session link, the hidden role marker that
 * says which role wrote it, and, when every role posts as one account
 * (`single` mode), the role named in a visible header. Idempotent.
 */
export function attachSessionFooter(
  body: string,
  ctx: Pick<ToolContext, "role" | "projectId" | "mrIid" | "identityMode">,
): string {
  const header = `**${ctx.role}** ·`;
  const headed = ctx.identityMode === "single" && !body.startsWith(header)
    ? `${header} ${body}`
    : body;
  const footed = ctx.projectId
    ? withSessionFooter(
      headed,
      agencySessionUrl({
        projectId: ctx.projectId,
        mrIid: ctx.mrIid,
        role: ctx.role,
      }),
    )
    : headed;
  return withRoleMarker(footed, ctx.role);
}

export type CommentOutput = {
  posted: boolean;
  noteId: number;
  mrIid: number;
  commitSha: string;
  /** The merge request's page, when the comment went on one. */
  webUrl?: string;
  /** The note on the merge request. */
  noteUrl?: string;
  /** The commit a commit comment was left on. */
  commitUrl?: string;
};

export type CommentImage = {
  /** A local path the session can read: a Hunt run screenshot or a recording. */
  path: string;
  /** A short caption shown above the file. */
  caption?: string;
};

/** Files that show a flow rather than one state of it. */
const RECORDING = /\.(mp4|webm|cast)$/i;

/** Heading for the uploaded files, naming only the kinds that are there. */
function visualHeading(images: readonly CommentImage[]): string {
  const recordings = images.filter((image) => RECORDING.test(image.path)).length;
  if (recordings === 0) return "Screenshots";
  return recordings === images.length ? "Recordings" : "Screenshots and recordings";
}

/** Render the uploaded screenshots and recordings as one Markdown section. */
async function visualSection(
  ctx: ToolContext,
  images: readonly CommentImage[],
): Promise<string> {
  const rendered: string[] = [];
  // A relative path is relative to the repository, as `git_push_branch` paths
  // are: the session starts above the clone, so the process cwd is not it.
  const root = projectRoot();
  for (const image of images) {
    const path = isAbsolute(image.path) ? image.path : join(root, image.path);
    const uploaded = await ctx.forge.uploadFile(path);
    const caption = image.caption?.trim();
    rendered.push(
      caption ? `**${caption}**\n\n${uploaded.markdown}` : uploaded.markdown,
    );
  }
  return `### ${visualHeading(images)}\n\n${rendered.join("\n\n")}`;
}

export async function comment(
  ctx: ToolContext,
  args: { body: string; images?: readonly CommentImage[] },
  step: StepRunner,
): Promise<CommentOutput> {
  assertAllowed(ctx, "mr.comment");
  const mrIid = ctx.mrIid;
  const images = args.images ?? [];
  if (mrIid > 0) {
    const note = await step.do("comment", async () => {
      const body = images.length > 0
        ? `${args.body.trim()}\n\n${await visualSection(ctx, images)}`
        : args.body;
      return ctx.forge.addChangeNote(mrIid, attachSessionFooter(body, ctx));
    });
    const links = await linksOf(ctx);
    return {
      posted: true,
      noteId: note.id,
      mrIid,
      commitSha: "",
      ...(links
        ? { webUrl: links.change(mrIid), noteUrl: links.changeNote(mrIid, note.id) }
        : {}),
    };
  }
  if (images.length > 0) {
    throw new Error("Images need a merge request; a commit comment has no MR");
  }
  const commitSha = ctx.commitSha;
  if (commitSha) {
    const note = await step.do("comment", () =>
      ctx.forge.addCommitComment(
        commitSha,
        attachSessionFooter(args.body, ctx),
      ),
    );
    const links = await linksOf(ctx);
    return {
      posted: true,
      noteId: note.id ?? 0,
      mrIid: 0,
      commitSha,
      ...(links ? { commitUrl: links.commit(commitSha) } : {}),
    };
  }
  throw new Error("No merge request iid or commit SHA in context");
}

export type PlanItem = {
  kind: "milestone" | "epic" | "task";
  slug: string;
  title: string;
  body: string;
  parentSlug?: string;
};

export type SplitToPlansOutput = {
  written: string[];
  count: number;
  committed: boolean;
};

export async function splitToPlans(
  ctx: ToolContext,
  data: {
    items: PlanItem[];
    specSlug?: string;
    sourceMrIid?: number;
  },
  step: StepRunner,
): Promise<SplitToPlansOutput> {
  assertAllowed(ctx, "spec.splitToPlans");
  const root = projectRoot();
  const written: string[] = [];
  for (const item of data.items) {
    const dirKind = item.kind === "milestone"
      ? "milestones"
      : item.kind === "epic"
      ? "epics"
      : "tasks";
    const rel = join(".slopkit", "plans", dirKind, item.slug, "plan.md");
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    const body = `${item.body.trim()}\n`;
    const text = serializeFrontmatter({
      title: item.title,
      status: STATUS.draft,
      kind: item.kind,
      ...(item.parentSlug ? { parent: item.parentSlug } : {}),
      ...(data.specSlug ? { spec: data.specSlug } : {}),
      ...(data.sourceMrIid ? { source_mr_iid: data.sourceMrIid } : {}),
      ...(ctx.mrIid ? { split_from_mr_iid: ctx.mrIid } : {}),
    }, body);
    await writeFile(abs, text, "utf8");
    written.push(rel);
  }

  if (ctx.mrIid) {
    const mode = process.env.KIT_AGENT_MODE || "agent";
    const markerName = mode === "epic-split"
      ? `.kit-split-epic-mr-${ctx.mrIid}`
      : `.kit-split-mr-${ctx.mrIid}`;
    const markerRel = join(".slopkit", "plans", markerName);
    await mkdir(dirname(join(root, markerRel)), { recursive: true });
    await writeFile(
      join(root, markerRel),
      `split_at=${new Date().toISOString()}\nitems=${written.length}\n`,
      "utf8",
    );
    written.push(markerRel);
  }

  const defaultBranch = process.env.CI_DEFAULT_BRANCH || "main";
  const shouldCommit = process.env.KIT_AGENT_MODE === "split" ||
    process.env.KIT_AGENT_MODE === "epic-split" ||
    process.env.CI_COMMIT_BRANCH === defaultBranch;
  if (shouldCommit && written.length > 0) {
    const actions: Array<{
      action: "create" | "update";
      filePath: string;
      content: string;
    }> = [];
    for (const rel of written) {
      const content = await readFile(join(root, rel), "utf8");
      const existing = await ctx.forge.getFile(rel, defaultBranch);
      actions.push({
        action: (existing ? "update" : "create") as "create" | "update",
        filePath: rel,
        content,
      });
    }
    const mode = process.env.KIT_AGENT_MODE || "split";
    await step.do("commit", async () => {
      await ctx.forge.commitFiles({
        branch: defaultBranch,
        commitMessage: mode === "epic-split"
          ? `kit: split tasks from epic` +
            (ctx.mrIid ? ` !${ctx.mrIid}` : "")
          : `kit: split plans from spec` +
            (ctx.mrIid ? ` !${ctx.mrIid}` : ""),
        actions,
      });
      // Flue durable steps reject undefined; return a recorded value.
      return null;
    });
  }

  return { written, count: written.length, committed: shouldCommit };
}

export type OpenDraftInput = {
  kind: "epic" | "task" | "docs" | "spec" | "refactor";
  slug: string;
  title: string;
  planPath?: string;
  paths?: string[];
  sourceBranch?: string;
  description?: string;
  preview?: boolean;
};

export type OpenDraftOutput = {
  mrIid: number;
  webUrl: string;
  sourceBranch: string;
  labels: string[];
};

/** What one `kind` decides when its MR opens. */
type OpenDraftRules = {
  /** Branch name when the caller names none. */
  branch: (slug: string, role: ToolContext["role"]) => string;
  /** Files this MR commits: the caller's paths, or its plan file. */
  commitPaths: (data: OpenDraftInput) => string[];
  /** Raised when `commitPaths` is empty, naming what this kind needed. */
  missingPaths: string;
  commitMessage: (slug: string) => string;
  labels: (data: OpenDraftInput, role: ToolContext["role"]) => string[];
  draft: boolean;
  /** Whether the plan file records the new MR's iid. */
  linkPlan: boolean;
};

const PLAN_MISSING = "plan file not found: (missing planPath)";
const planPaths = (data: OpenDraftInput) =>
  data.planPath ? [data.planPath] : [];
const fileListPaths = (data: OpenDraftInput) => data.paths ?? [];

/**
 * The one place a kind's branch, commit message, labels and draft flag are
 * decided.
 *
 * These were four separate `kind === …` chains inside `openDraft`, so a new
 * kind meant editing all four and was easy to add to three. The entries are
 * data: adding a kind is one block here.
 */
const OPEN_DRAFT_RULES: Record<OpenDraftInput["kind"], OpenDraftRules> = {
  epic: {
    branch: (slug) => `plan/epic/${slug}`,
    commitPaths: planPaths,
    missingPaths: PLAN_MISSING,
    commitMessage: (slug) => `plan: ${slug}`,
    labels: () => [KIT.epic, STATUS.draft],
    draft: true,
    linkPlan: true,
  },
  task: {
    branch: (slug) => `plan/${slug}`,
    commitPaths: planPaths,
    missingPaths: PLAN_MISSING,
    commitMessage: (slug) => `plan: ${slug}`,
    labels: () => [KIT.task, STATUS.draft],
    draft: true,
    linkPlan: true,
  },
  spec: {
    branch: (slug, role) =>
      role === "janitor" ? janitorPlanBranch(slug) : `spec/${slug}`,
    commitPaths: planPaths,
    missingPaths: PLAN_MISSING,
    commitMessage: (slug) => `spec: ${slug}`,
    labels: (_data, role) => [
      KIT.spec,
      ...(role === "guardian" ? [KIT.protector] : []),
      STATUS.draft,
    ],
    draft: true,
    linkPlan: true,
  },
  docs: {
    branch: (slug) => `docs/${slug}`,
    commitPaths: fileListPaths,
    missingPaths: "docs MR needs paths",
    commitMessage: (slug) => `docs: ${slug}`,
    labels: (data) => [
      KIT.docs,
      STATUS.readyForReview,
      ...(data.preview ? [KIT.preview] : []),
    ],
    draft: false,
    linkPlan: false,
  },
  refactor: {
    branch: (slug) => `refactor/${slug}`,
    commitPaths: fileListPaths,
    missingPaths: "refactor MR needs paths",
    commitMessage: (slug) => `refactor: ${slug}`,
    labels: () => [KIT.refactor, STATUS.readyForReview],
    draft: false,
    linkPlan: false,
  },
};

/**
 * Refuse a second MR in a lane the janitor already has open.
 *
 * Read before the first write, so a refused open leaves no branch, commit, or
 * MR behind. Only the janitor is scoped: the scaffolder opens many specs, and
 * the documenter opens docs MRs, so the rule follows the role rather than the
 * kind.
 *
 * The error is the instruction: a run that cannot open its MR must say what is
 * already waiting instead of inventing a second slot.
 */
async function assertJanitorLaneFree(
  ctx: ToolContext,
  kind: OpenDraftInput["kind"],
): Promise<void> {
  if (ctx.role !== "janitor") return;
  const lane: JanitorLane | null = kind === "refactor"
    ? "refactor"
    : kind === "spec"
    ? "plan"
    : null;
  if (!lane) return;
  const label = lane === "refactor" ? KIT.refactor : KIT.spec;
  const mrs = (await ctx.forge.listOpenChangesByLabels([label]))
    .map(toJanitorLaneMr);
  const holder = openJanitorLaneMr(lane, mrs);
  if (!holder) return;
  throw new Error(
    `an open ${label} MR (!${holder.iid}) already fills the janitor's ${lane} lane; ` +
      `only one is open at a time — leave that lane to its MR`,
  );
}

/**
 * Refuse a clean-up run's second MR of the day, whatever its kind.
 *
 * A run opens one MR, direct or planned, and a project gets one run a day. The
 * lane check cannot hold that: the two lanes are separate, and a refactor that
 * merged leaves its lane free again. `runDate` is the day the run started, so a
 * run that passes midnight still finds its own MR.
 *
 * Only a run with no MR of its own is scoped. A person who mentions the janitor
 * on an MR may still get the plan they asked for.
 */
async function assertJanitorRunHasNoMr(ctx: ToolContext): Promise<void> {
  if (ctx.role !== "janitor" || ctx.mrIid > 0) return;
  const opened = await janitorMrSince(ctx.forge, ctx.runDate ?? utcDay());
  if (!opened) return;
  throw new Error(
    `the janitor already opened !${opened.iid} today; a project gets one ` +
      `clean-up MR a day, direct or planned — finish the run without another`,
  );
}

/**
 * Refuse a guardian spec while the previous one's work is still open.
 *
 * The guardian merges its own spec, so an open spec is not what holds the lane:
 * its split children are. `src/gitlab/guardian-lane.ts` decides, and the daily
 * dispatch reads the same rule, so a held lane neither starts a run nor opens
 * an MR.
 */
async function assertGuardianLaneFree(
  ctx: ToolContext,
  kind: OpenDraftInput["kind"],
  defaultBranch: string,
): Promise<void> {
  if (ctx.role !== "guardian" || kind !== "spec") return;
  const holder = await guardianLaneHolder(ctx.forge, defaultBranch);
  if (!holder) return;
  throw new Error(
    `!${holder.iid} (${holder.reason}) still holds the guardian's lane; ` +
      `open the next spec once the previous one's MRs have closed`,
  );
}

/** The janitor's last `openDraft` in this process, settled or not. */
let janitorOpen: Promise<unknown> = Promise.resolve();

/**
 * Open an MR. The janitor's opens run one after another: Flue runs the tool
 * calls of one response in parallel, and two that checked the day's limit
 * together would both find it free.
 */
export function openDraft(
  ctx: ToolContext,
  data: OpenDraftInput,
  step: StepRunner,
): Promise<OpenDraftOutput> {
  if (ctx.role !== "janitor") return openDraftNow(ctx, data, step);
  const opened = janitorOpen.then(() => openDraftNow(ctx, data, step));
  janitorOpen = opened.catch(() => {});
  return opened;
}

async function openDraftNow(
  ctx: ToolContext,
  data: OpenDraftInput,
  step: StepRunner,
): Promise<OpenDraftOutput> {
  assertAllowed(ctx, "mr.openDraft");
  const rules = OPEN_DRAFT_RULES[data.kind];
  const root = projectRoot();
  const branch = data.sourceBranch || rules.branch(data.slug, ctx.role);
  const defaultBranch = process.env.CI_DEFAULT_BRANCH || "main";
  const commitPaths = rules.commitPaths(data);
  if (commitPaths.length === 0) throw new Error(rules.missingPaths);

  await assertJanitorLaneFree(ctx, data.kind);
  await assertJanitorRunHasNoMr(ctx);
  await assertGuardianLaneFree(ctx, data.kind, defaultBranch);

  await step.do("create-branch", async () => {
    await ctx.forge.createBranch(branch, defaultBranch);
    // Flue durable steps reject undefined; return a recorded value.
    return null;
  });
  const actions: Array<{
    action: "create" | "update";
    filePath: string;
    content: string;
  }> = [];
  for (const filePath of commitPaths) {
    let content: string;
    try {
      content = await readFile(join(root, filePath), "utf8");
    } catch {
      throw new Error(`file not found: ${filePath}`);
    }
    const existing = await ctx.forge.getFile(filePath, branch);
    actions.push({
      action: existing ? "update" : "create",
      filePath,
      content,
    });
  }
  await step.do("commit", async () => {
    await ctx.forge.commitFiles({
      branch,
      commitMessage: rules.commitMessage(data.slug),
      actions,
    });
    // Flue durable steps reject undefined; return a recorded value.
    return null;
  });

  const labels = rules.labels(data, ctx.role);
  const mr = await step.do("open-mr", async () => {
    const created = await ctx.forge.createChange({
      sourceBranch: branch,
      targetBranch: defaultBranch,
      title: data.title,
      // Generic on purpose: an MR may open with no description. The planning
      // agent writes the plan block with `mr_update_description` in the same
      // run, and a stub line ("Opened by …") only hides a run that forgot to.
      description: data.description ?? "",
      labels,
      draft: rules.draft,
    });
    // Record only the small identity, not the whole MR payload.
    return { iid: created.number, web_url: created.url };
  });

  // Record the MR on the plan file itself.
  //
  // This is the only durable spec → epic → task edge: labels carry the kind and
  // nothing carries the parent, so a plan without its own iid cannot be joined
  // to the MR it describes. The link is committed to the same branch (so the MR
  // shows it) and written to the workdir copy (so a later agent commit does not
  // revert it).
  //
  // Docs and refactors are skipped: they commit a list of files and are not
  // part of the tree.
  if (rules.linkPlan && data.planPath) {
    const planPath = data.planPath;
    await step.do("link-plan", async () => {
      const content = await readFile(join(root, planPath), "utf8");
      const existing = parseFrontmatter(content);
      if (existing.frontmatter.mr_iid === mr.iid) return null;
      const next = serializeFrontmatter(
        { ...existing.frontmatter, mr_iid: mr.iid },
        existing.body,
      );
      await ctx.forge.commitFiles({
        branch,
        commitMessage: `plan: link ${data.slug} to !${mr.iid}`,
        actions: [{ action: "update", filePath: planPath, content: next }],
      });
      await writeFile(join(root, planPath), next, "utf8");
      return null;
    });
  }

  return {
    mrIid: mr.iid,
    webUrl: mr.web_url,
    sourceBranch: branch,
    labels,
  };
}

export type PushBranchInput = {
  commitMessage: string;
  paths: string[];
  /** Repo-relative paths to delete on the branch, in the same commit. */
  removals?: string[];
  branch?: string;
};

export type PushBranchOutput = {
  pushed: boolean;
  reason: string;
  branch: string;
  files: string[];
  removed: string[];
  /** The merge of the target branch this push carried, as `main@1a2b3c4d`. */
  merged?: string;
  /** The branch's page on the host. */
  branchUrl?: string;
  /** The merge request the branch belongs to, when the session has one. */
  webUrl?: string;
};

export async function pushBranch(
  ctx: ToolContext,
  data: PushBranchInput,
  step: StepRunner,
): Promise<PushBranchOutput> {
  assertAllowed(ctx, "git.pushBranch");
  const paths = data.paths.map(repoPath);
  const removals = (data.removals ?? []).map(repoPath);
  const both = removals.filter((rel) => paths.includes(rel));
  if (both.length > 0) {
    throw new Error(`Cannot push and remove the same path: ${both.join(", ")}`);
  }
  // The whole push is one durable step: recovery replays the recorded
  // outcome instead of re-reading files (which would report "unchanged"
  // and hide that the push already happened).
  const out: PushBranchOutput = await step.do("push", async () => {
    const root = projectRoot();
    const branch = await resolvePushBranch(ctx, data.branch);
    if (!branch) throw new Error("No branch to push to");

    const identity = memoryCommitIdentity(ctx.role);
    const merge = await pushLocalMerge({
      root,
      branch,
      destination: async () => ({
        target: await targetBranchOf(ctx, branch),
        own: await resolvePushBranch(ctx) === branch,
      }),
      commitMessage: data.commitMessage,
      paths,
      removals,
      identity: {
        name: process.env.GIT_AUTHOR_NAME || identity.name,
        email: process.env.GIT_AUTHOR_EMAIL || identity.email,
      },
      token: forgeTokenFromEnv(),
      ...(forgeKindFromEnv() === "github" ? { gitUser: "x-access-token" } : {}),
    });
    if (merge) {
      return {
        pushed: true,
        reason: "",
        branch,
        files: paths,
        removed: removals,
        merged: merge.merged,
      };
    }

    const actions: Array<{
      action: "create" | "update" | "delete";
      filePath: string;
      content?: string;
    }> = [];
    for (const rel of paths) {
      const abs = join(root, rel);
      await access(abs, constants.R_OK);
      const content = await readFile(abs, "utf8");
      const existing = await ctx.forge.getFile(rel, branch);
      // Skip unchanged files — GitLab will happily create an empty commit
      // for an update with identical content.
      if (existing === content) continue;
      actions.push({
        action: existing === null ? "create" : "update",
        filePath: rel,
        content,
      });
    }
    // A removal needs no local file: it names what must be gone from the
    // branch. Skipping an absent path keeps a retried push idempotent.
    for (const rel of removals) {
      const existing = await ctx.forge.getFile(rel, branch);
      if (existing === null) continue;
      actions.push({ action: "delete", filePath: rel });
    }
    if (actions.length === 0) {
      return {
        pushed: false,
        reason: paths.length === 0 && removals.length === 0
          ? "no paths"
          : "unchanged",
        branch,
        files: [],
        removed: [],
      };
    }
    await ctx.forge.commitFiles({
      branch,
      commitMessage: data.commitMessage,
      actions,
    });
    return {
      pushed: true,
      reason: "",
      branch,
      files: actions.map((a) => a.filePath),
      removed: actions.filter((a) => a.action === "delete").map((a) =>
        a.filePath
      ),
    };
  });
  const links = await linksOf(ctx);
  if (!links) return out;
  return {
    ...out,
    branchUrl: links.branch(out.branch),
    ...(ctx.mrIid > 0 ? { webUrl: links.change(ctx.mrIid) } : {}),
  };
}

/** The branch a push to `branch` is meant to merge into. */
async function targetBranchOf(ctx: ToolContext, branch: string): Promise<string> {
  if (ctx.mrIid > 0) {
    const mr = await ctx.forge.getChange(ctx.mrIid);
    if (mr.sourceBranch === branch && mr.targetBranch) return mr.targetBranch;
  }
  return process.env.CI_DEFAULT_BRANCH || "main";
}

export type AskHumanInput = {
  question: string;
  mrIid?: number;
};

export type AskHumanOutput = {
  asked: boolean;
  mrIid: number;
  label: string;
  noteId: number;
  /** The merge request's page. */
  webUrl?: string;
  /** The question's note. */
  noteUrl?: string;
  /** False when the MR already carried `human::question`. */
  labelAdded: boolean;
};

/**
 * The one way an agent asks for a human: mark the MR and say what it needs.
 *
 * `human::question` is the dedicated label the relay watches. The note is the
 * question itself, so the answer arrives as a reply on the same MR; the relay
 * clears the label when a human replies and wakes the role that asked. An open
 * question also blocks `mr_merge`, so a question cannot be skipped by merging
 * over it.
 */
export async function askHuman(
  ctx: ToolContext,
  data: AskHumanInput,
  step: StepRunner,
): Promise<AskHumanOutput> {
  assertAllowed(ctx, "mr.askHuman");
  const question = data.question.trim();
  if (!question) {
    throw new Error(
      "mr_ask_human needs the question: it is the note the human answers",
    );
  }
  const mrIid = data.mrIid ?? ctx.mrIid;
  if (!mrIid) throw new Error("No merge request iid in context");
  const mr = await ctx.forge.getChange(mrIid);
  if (mr.state !== "open") {
    throw new Error(
      `cannot ask a human on a ${mr.state} merge request (question is live-work)`,
    );
  }
  const labelAdded = !mr.labels.includes(HUMAN.question);
  const note = await step.do("ask", async () => {
    if (labelAdded) {
      await ctx.forge.updateChange(mrIid, {
        labels: [...mr.labels, HUMAN.question],
      });
    }
    const created = await ctx.forge.addChangeNote(
      mrIid,
      attachSessionFooter(
        `**SlopKit ${ctx.role} asks a human:**\n\n${question}`,
        { role: ctx.role, projectId: ctx.projectId, mrIid },
      ),
    );
    return { id: created.id };
  });
  const links = await linksOf(ctx);
  return {
    asked: true,
    mrIid,
    label: HUMAN.question,
    noteId: note.id,
    labelAdded,
    ...(links
      ? { webUrl: links.change(mrIid), noteUrl: links.changeNote(mrIid, note.id) }
      : {}),
  };
}

export type MergeOutput = Record<string, string | boolean>;

/**
 * Clear every live-work label from an MR this call just merged.
 *
 * The rule — read, filter, write, and what each failure may leave behind — is
 * `clearLiveWorkLabelsAfterMerge` in `src/gitlab/merged-labels.ts`, shared
 * with the relay's merge webhook. What stays here is this door's transport
 * and its fallback: a failed read must not leave the status on the merged MR,
 * so it writes the pre-merge list with the same markers removed — the exact set
 * that was on the MR a moment before the merge, never a superset, and never a
 * status.
 *
 * Known window: `updateMergeRequest({ labels })` writes the whole list read a
 * moment earlier, so a human label edit landing between the re-read and the
 * write is lost. It is one call on an already-merged MR; a label-events round
 * trip would not close it.
 *
 * An `mr_set_status` that starts or replays after this writes nothing, because
 * the MR carries no status to leave. Only one that read the MR before the strip
 * and writes after it can still re-add a label; the nightly stall report names
 * any record that escaped.
 */
async function clearMergedMrLabels(
  ctx: ToolContext,
  mrIid: number,
  preMergeLabels: readonly string[],
): Promise<void> {
  const clear = await clearLiveWorkLabelsAfterMerge(
    {
      read: async () => (await ctx.forge.getChange(mrIid)).labels,
      write: async (labels) => {
        await ctx.forge.updateChange(mrIid, {
          labels,
        });
      },
    },
    preMergeLabels,
  );
  if (clear.readError !== undefined) {
    console.error(
      `merge: labels unreadable after merge, using the pre-merge list ` +
        `(${errorMessage(clear.readError).slice(0, 160)})`,
    );
  }
  if (clear.writeError !== undefined) {
    // A label write never turns a successful merge into a failed tool call:
    // the merge happened, and the tracker is the alarm for the rest.
    console.error(
      `merge: live-work labels not cleared (${
        errorMessage(clear.writeError).slice(0, 160)
      })`,
    );
  }
}

export async function merge(
  ctx: ToolContext,
  data: { mrIid?: number },
  step: StepRunner,
): Promise<MergeOutput> {
  assertAllowed(ctx, "mr.merge");
  const mrIid = data.mrIid ?? ctx.mrIid;
  if (!mrIid) throw new Error("No merge request iid in context");
  const mr = await ctx.forge.getChange(mrIid);
  if (mr.state === "merged") {
    return { merged: true, reason: "already_merged" };
  }
  const labels = data.mrIid !== undefined
    ? mr.labels
    : await ctx.getCurrentLabels();
  const status = parseMrStatus(labels);
  const docsMerge = ctx.role === "documenter" && docsMergeReady(labels);
  const specMerge = ctx.role === "guardian" &&
    labels.includes(KIT.spec) && labels.includes(KIT.protector);
  if (!docsMerge && !specMerge && status !== STATUS.deployApproved) {
    return {
      merged: false,
      reason: "not_deploy_approved",
      status: status ?? "",
    };
  }
  // Roles keep their lanes now that no human approval narrows them: a
  // documenter merges docs, a guardian merges its protector spec, a janitor
  // merges its refactor lane. The developer (and the operator) merge the work.
  if (ctx.role === "documenter" && !docsMerge) {
    return {
      merged: false,
      reason: "not_docs_lane",
      detail: "the documenter merges kit::docs MRs only",
      status: status ?? "",
    };
  }
  if (ctx.role === "guardian" && !specMerge) {
    return {
      merged: false,
      reason: "not_guardian_spec",
      detail: "the guardian merges its own kit::spec + kit::protector MR only",
      status: status ?? "",
    };
  }
  if (ctx.role === "janitor" && !labels.includes(KIT.refactor)) {
    return {
      merged: false,
      reason: "not_refactor_lane",
      detail: "the janitor merges kit::refactor MRs only",
      status: status ?? "",
    };
  }
  // One owner per lane: now that no approval narrows merges, a developer or
  // operator session would otherwise merge the janitor's refactor MR.
  if (ctx.role !== "janitor" && labels.includes(KIT.refactor)) {
    return {
      merged: false,
      reason: "not_refactor_lane",
      detail: "kit::refactor MRs merge in the janitor lane only",
      status: status ?? "",
    };
  }
  // The only human interaction the workflow requires: an agent asked a question
  // and nobody answered yet. The relay clears the label when a human replies
  // (and wakes the agent), so this is a genuine open question, not a gate.
  if (labels.includes(HUMAN.question)) {
    return {
      merged: false,
      reason: "question_open",
      detail:
        "answer the question on the MR; a human reply clears human::question and wakes the agent, and a person can remove the label by hand",
      status: status ?? "",
    };
  }
  // A guardian spec is documentation only. Do not block its merge on the
  // project's (slow, unrelated) CI — that wait can exceed the runtime's
  // per-turn work timeout. Fix MRs still require a green pipeline.
  // A documentation commit is markdown only, so its pipeline is `skipped` — and
  // so, on some projects, is every job of the pipeline for the commit before it.
  // The gate therefore reads the newest pipeline that actually ran: green there
  // means the tree that was built is the tree that lands, and "nothing ran" is
  // not a failure.
  if (!specMerge) {
    const pipelines = await ctx.forge.listCiRuns(mrIid);
    const latest = pipelines.find((pipeline) =>
      pipeline.status !== "skipped" && pipeline.status !== "manual"
    );
    if (latest && latest.status !== "success") {
      // A verdict posted as a commit status can leave the pipeline `failed`
      // with every job passed; that run is green for the gate. An unknown
      // judgement (no job listing, a failed read) keeps the refusal.
      const failedWithoutJob = latest.status === "failed" &&
        await judgeRunFromForge(ctx.forge, latest.id) === "not_ci_failed";
      if (!failedWithoutJob) {
        return {
          merged: false,
          reason: "pipeline_not_green",
          pipelineStatus: latest.status,
          webUrl: latest.url ?? "",
        };
      }
    }
  }
  if (mr.hasConflicts) {
    return {
      merged: false,
      reason: "conflicts",
      targetBranch: mr.targetBranch,
    };
  }
  if (mr.draft) {
    await step.do("undraft", () =>
      ctx.forge.updateChange(mrIid, {
        draft: false,
        title: undraftTitle(mr.title),
      }),
    );
  }
  try {
    const merged = await step.do("merge", async () => {
      // On GitHub the repository's rules decide: the merge happens now or
      // auto-merge waits for its required checks and reviews.
      const result = await ctx.forge.mergeChange(mrIid, {
        ...(mr.headSha ? { sha: mr.headSha } : {}),
        ...(ctx.forge.kind === "github" ? { whenChecksPass: true } : {}),
      });
      return { state: result.state, web_url: result.url };
    });
    if (merged.state === "merged") {
      await clearMergedMrLabels(ctx, mrIid, labels);
    } else if (ctx.forge.kind === "github" && merged.state === "open") {
      return {
        merged: false,
        reason: "auto_merge_enabled",
        webUrl: merged.web_url,
      };
    }
    return { merged: merged.state === "merged", webUrl: merged.web_url };
  } catch (error) {
    const message = errorMessage(error);
    if (/409|cannot be merged|conflict/i.test(message)) {
      return {
        merged: false,
        reason: "conflicts",
        targetBranch: mr.targetBranch,
      };
    }
    throw error;
  }
}

/** Prefer explicit arg → CI MR source branch env → MR API → commit ref. */
export async function resolvePushBranch(
  ctx: Pick<ToolContext, "mrIid" | "forge">,
  explicit?: string,
): Promise<string> {
  if (explicit?.trim()) return explicit.trim();
  const fromCi = (process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || "").trim();
  if (fromCi && fromCi !== "HEAD") return fromCi;
  if (ctx.mrIid) {
    const mr = await ctx.forge.getChange(ctx.mrIid);
    if (mr.sourceBranch) return mr.sourceBranch;
  }
  const ref = (process.env.CI_COMMIT_REF_NAME || "").trim();
  if (ref && ref !== "HEAD") return ref;
  return "";
}
