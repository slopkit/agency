/**
 * The relay's own writes that put a repository and its work on the lane, for
 * connections that have no CI template doing them: a GitHub repository, or a
 * stored GitLab connection whose projects do not include `agentic.yml`.
 *
 * - `ensureLabelCatalog`: the `kit`/`status`/`human` labels, on enrolment.
 * - `createLabelWakeGate`: one wake per label state. GitHub sends one
 *   `labeled`/`unlabeled` delivery per label, so a status change (remove the
 *   old, add the new) arrives as two deliveries that read the same state.
 * - `openLaneFromIssue`: a summon on an issue opens a lane change for it.
 */
import {
  isHumanLabel,
  isKitLabel,
  isStatusLabel,
  KIT,
  LABEL_CATALOG,
  parseMrStatus,
  STATUS,
} from "../gitlab/labels.ts";
import type { Forge, ForgeKind } from "../forge/types.ts";
import { forgeText } from "../forge/vocabulary.ts";
import { parseFrontmatter, serializeFrontmatter } from "../sync/frontmatter.ts";
import type { KitRole } from "../roles.ts";

function slugify(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48)
    .replace(/-+$/, "");
}

/** A repository is enrolled when one of these is on its default branch. */
export const ENROLMENT_FILES = [".slopkit/config.ts", ".slopkit/config.mjs"] as const;

export async function isEnrolled(
  forge: Pick<Forge, "getFile">,
  ref: string,
): Promise<boolean> {
  for (const path of ENROLMENT_FILES) {
    if ((await forge.getFile(path, ref)) !== null) return true;
  }
  return false;
}

/**
 * Create or refresh every label of the agency catalog. The forge maps the
 * names (`status::ready` is `status:ready` on GitHub).
 */
export async function ensureLabelCatalog(
  forge: Pick<Forge, "upsertLabel">,
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  for (const label of LABEL_CATALOG) {
    const action = await forge.upsertLabel({
      name: label.name,
      color: label.color,
      description: label.description,
    });
    if (action === "created") created += 1;
    else updated += 1;
  }
  return { created, updated };
}

/** The labels that choose a role: kinds, statuses and the human lane. */
function laneLabels(labels: readonly string[]): string[] {
  return labels
    .filter((l) => isKitLabel(l) || isStatusLabel(l) || isHumanLabel(l))
    .sort();
}

/**
 * Admits one wake per change and lane-label state within `windowMs`.
 *
 * The state is read after the deliveries settle, so both deliveries of one
 * status change see the same labels and the second is refused. A change that
 * comes back to a state later (review, changes requested, review again) is
 * minutes apart, well outside the window.
 */
export function createLabelWakeGate(opts: {
  windowMs: number;
  now?: () => number;
}) {
  const now = opts.now ?? Date.now;
  const seen = new Map<string, number>();
  return {
    admit(change: string, labels: readonly string[]): boolean {
      const at = now();
      for (const [key, when] of seen) {
        if (at - when >= opts.windowMs) seen.delete(key);
      }
      const key = `${change}\n${laneLabels(labels).join(",")}`;
      if (seen.has(key)) return false;
      seen.set(key, at);
      return true;
    },
  };
}

/**
 * The labels that put a change with no status on the lane, at the step the
 * summoned role works: a person who opens a plain change and summons the
 * developer has asked for it to be built, and the developer's own status
 * moves need a status to move from. Null when the change already has a
 * status, or the role does not start work. A reviewer or tester asked onto
 * someone's own change is a one-off: the lane would end in an agent merging it.
 */
export function summonLaneLabels(
  role: KitRole,
  labels: readonly string[],
): string[] | null {
  if (parseMrStatus([...labels])) return null;
  const status: Partial<Record<KitRole, string>> = {
    scaffolder: STATUS.draft,
    planner: STATUS.draft,
    developer: STATUS.ready,
  };
  const next = status[role];
  if (!next) return null;
  const hasKind = labels.some(isKitLabel);
  const kind = role === "scaffolder" ? KIT.spec : KIT.task;
  return [...labels, ...(hasKind ? [] : [kind]), next];
}

type IssueLane = {
  kind: "spec" | "task";
  labels: string[];
  branch: string;
  path: string;
  /** The keyword that links the change to the issue. */
  link: "Closes" | "Part of";
};

/**
 * The lane a summon on an issue starts. The scaffolder sizes a spec; the
 * planner plans a task; the developer builds a task the issue already
 * describes well enough. Other roles work on an existing change.
 */
export function issueLaneFor(role: KitRole, issueNumber: number): IssueLane | null {
  const slug = `issue-${issueNumber}`;
  switch (role) {
    case "scaffolder":
      return {
        kind: "spec",
        labels: [KIT.spec, STATUS.draft],
        branch: `spec/${slug}`,
        path: `.slopkit/specs/${slug}/SPEC.md`,
        link: "Part of",
      };
    case "planner":
    case "developer":
      return {
        kind: "task",
        labels: [KIT.task, role === "planner" ? STATUS.draft : STATUS.ready],
        branch: `plan/${slug}`,
        path: `.slopkit/plans/tasks/${slug}/plan.md`,
        link: "Closes",
      };
    default:
      return null;
  }
}

export const ISSUE_LANE_ROLES: readonly KitRole[] = ["scaffolder", "planner", "developer"];

export type IssueLaneOutcome =
  | { action: "opened"; number: number; url: string; kind: "spec" | "task" }
  | { action: "exists"; number: number; url: string }
  | { action: "unsupported"; role: KitRole }
  | { action: "closed" };

function laneFileBody(
  lane: IssueLane,
  issue: { number: number; title: string; description: string; url: string },
): string {
  const text = issue.description.trim();
  return [
    `# ${issue.title.trim() || `Issue #${issue.number}`}`,
    "",
    `${lane.link} #${issue.number}.`,
    "",
    text || "_The issue has no description._",
    "",
  ].join("\n");
}

/**
 * Open the lane change a summon on an issue asked for.
 *
 * The change carries the lane's kind and status from the start, so the open
 * (or its label deliveries) wakes the role the labels name: the scaffolder on
 * a draft spec, the planner on a draft task, the developer on a ready one. The
 * plan file carries `mr_iid`, like one an agent opened, so push sync keeps the
 * change's description in step with it.
 *
 * One change per issue and lane: a second summon links the open one.
 */
export async function openLaneFromIssue(
  forge: Pick<
    Forge,
    | "kind"
    | "getIssue"
    | "addIssueNote"
    | "listChangesBySourceBranch"
    | "createBranch"
    | "getFile"
    | "commitFiles"
    | "createChange"
  >,
  args: {
    issueNumber: number;
    role: KitRole;
    defaultBranch: string;
    actor?: string;
  },
): Promise<IssueLaneOutcome> {
  const kind: ForgeKind = forge.kind;
  const say = (text: string) => forge.addIssueNote(args.issueNumber, forgeText(text, kind));
  const lane = issueLaneFor(args.role, args.issueNumber);
  if (!lane) {
    await say(
      `The ${args.role} works on a merge request, not an issue. On an issue, summon ` +
        `\`/agency scaffolder\` (a spec to size), \`/agency planner\` (a task to plan) or ` +
        `\`/agency developer\` (a task to build now), or summon the ${args.role} on its merge request.`,
    );
    return { action: "unsupported", role: args.role };
  }
  const issue = await forge.getIssue(args.issueNumber);
  if (issue.state !== "open") return { action: "closed" };

  const open = (await forge.listChangesBySourceBranch(lane.branch))
    .find((change) => change.state === "open");
  if (open) {
    await say(`This issue already has merge request !${open.number}: ${open.url}`);
    return { action: "exists", number: open.number, url: open.url ?? "" };
  }

  await forge.createBranch(lane.branch, args.defaultBranch);
  const body = laneFileBody(lane, issue);
  const existing = await forge.getFile(lane.path, lane.branch);
  await forge.commitFiles({
    branch: lane.branch,
    commitMessage: `${lane.kind === "spec" ? "spec" : "plan"}: ${slugify(issue.title) || `issue-${issue.number}`} (#${issue.number})`,
    actions: [{ action: existing === null ? "create" : "update", filePath: lane.path, content: body }],
  });
  const change = await forge.createChange({
    sourceBranch: lane.branch,
    targetBranch: args.defaultBranch,
    title: issue.title.trim() || `Issue #${issue.number}`,
    description: body,
    labels: lane.labels,
    draft: true,
  });
  // The only durable plan → change edge, as `mr_open_draft` writes it.
  const parsed = parseFrontmatter(body);
  await forge.commitFiles({
    branch: lane.branch,
    commitMessage: `plan: link issue-${issue.number} to !${change.number}`,
    actions: [{
      action: "update",
      filePath: lane.path,
      content: serializeFrontmatter({ ...parsed.frontmatter, mr_iid: change.number }, parsed.body),
    }],
  });
  const by = args.actor ? ` for @${args.actor}` : "";
  await say(
    `Opened merge request !${change.number}${by}: ${change.url ?? ""}\n\n` +
      `The ${args.role} picks it up from there.`,
  );
  return { action: "opened", number: change.number, url: change.url ?? "", kind: lane.kind };
}

const LANE_BRANCH = /^(?:spec|plan)\/issue-(\d+)$/;

/** The issue a lane branch (`spec/issue-3`, `plan/issue-3`) was opened for. */
export function issueOfLaneBranch(branch: string | undefined): number | null {
  const match = branch ? LANE_BRANCH.exec(branch) : null;
  return match?.[1] ? Number(match[1]) : null;
}

/**
 * Close the issue a merged task's lane was opened for. The change's
 * description is the plan by then (push sync projects it), so no closing
 * keyword survives for the forge to act on.
 */
export async function closeLaneIssue(
  forge: Pick<Forge, "kind" | "getIssue" | "addIssueNote" | "updateIssue">,
  args: { issueNumber: number; changeNumber: number },
): Promise<"closed" | "already-closed"> {
  const issue = await forge.getIssue(args.issueNumber);
  if (issue.state !== "open") return "already-closed";
  await forge.addIssueNote(
    args.issueNumber,
    forgeText(`Done in !${args.changeNumber}, which merged.`, forge.kind),
  );
  await forge.updateIssue(args.issueNumber, { state: "closed" });
  return "closed";
}
