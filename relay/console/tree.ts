/**
 * The spec run: a spec, its epics, and its tasks as one object.
 *
 * The tree is read from plan frontmatter — `kind`, `parent`, `spec`, `mr_iid` —
 * because that is the only place the edges exist. A plan without `mr_iid` is an
 * orphan: it renders as a row with no status rather than borrowing a neighbour's.
 */
import type { KitFrontmatter } from "../../src/sync/frontmatter.ts";
import { parseAgencySessionName } from "../../src/runtime/session.ts";
import { STATUS } from "../../src/gitlab/labels.ts";
import { statusLabel, statusTone, type ConsoleSessionRef } from "./inbox.ts";

export type PlanKind = "spec" | "epic" | "task" | "milestone" | "unknown";

export type PlanEntry = {
  path: string;
  slug: string;
  kind: PlanKind;
  title?: string;
  parentSlug?: string;
  specSlug?: string;
  mrIid?: number;
};

export type TreeMr = {
  iid: number;
  title: string;
  state: string;
  status: string;
  webUrl: string;
};

export type TaskRow = {
  slug: string;
  title: string;
  path: string;
  status: string;
  statusText: string;
  tone: string;
  mrIid: number | null;
  url: string | null;
  state: string;
  session: ConsoleSessionRef | null;
};

export type EpicRow = TaskRow & {
  tasks: TaskRow[];
  merged: number;
  total: number;
};

export type SpecRun = {
  slug: string;
  title: string;
  path: string;
  sourceMrIid: number | null;
  url: string | null;
  epics: EpicRow[];
  orphans: TaskRow[];
  counts: { merged: number; active: number; blocked: number; total: number };
};

/** `.slopkit/plans/tasks/<slug>/plan.md` and `.slopkit/specs/<slug>/SPEC.md`. */
export function planIdentity(
  path: string,
): { kind: PlanKind; slug: string } | null {
  const parts = path.split("/");
  const file = parts.pop() ?? "";
  const slug = parts.pop() ?? "";
  const bucket = parts.pop() ?? "";
  if (!slug) return null;
  // .slopkit/specs/<slug>/SPEC.md
  if (bucket === "specs" && file === "SPEC.md") return { kind: "spec", slug };
  // .slopkit/plans/<bucket>/<slug>/plan.md
  if (file === "plan.md" && parts.at(-1) === "plans") {
    if (bucket === "epics") return { kind: "epic", slug };
    if (bucket === "tasks") return { kind: "task", slug };
    if (bucket === "milestones") return { kind: "milestone", slug };
  }
  return null;
}

export function toPlanEntry(
  path: string,
  frontmatter: KitFrontmatter,
): PlanEntry | null {
  const identity = planIdentity(path);
  if (!identity) return null;
  const kindFromFile = frontmatter.kind;
  const kind: PlanKind = kindFromFile === "epic" || kindFromFile === "task" ||
      kindFromFile === "spec" || kindFromFile === "milestone"
    ? kindFromFile
    : identity.kind;
  return {
    path,
    slug: identity.slug,
    kind,
    title: typeof frontmatter.title === "string"
      ? frontmatter.title
      : undefined,
    parentSlug: typeof frontmatter.parent === "string"
      ? frontmatter.parent
      : undefined,
    specSlug: typeof frontmatter.spec === "string"
      ? frontmatter.spec
      : undefined,
    mrIid: typeof frontmatter.mr_iid === "number"
      ? frontmatter.mr_iid
      : undefined,
  };
}

function row(
  plan: PlanEntry,
  mrs: Map<number, TreeMr>,
  sessions: Map<string, ConsoleSessionRef>,
  projectId: number,
): TaskRow {
  const mr = plan.mrIid != null ? mrs.get(plan.mrIid) : undefined;
  const session = mr ? sessions.get(`${projectId}-${mr.iid}`) ?? null : null;
  return {
    slug: plan.slug,
    title: plan.title || plan.slug,
    path: plan.path,
    status: mr?.status ?? "",
    statusText: mr ? statusLabel(mr.status) : "not linked",
    tone: mr ? statusTone(mr.status) : "unknown",
    mrIid: mr?.iid ?? plan.mrIid ?? null,
    url: mr?.webUrl ?? null,
    state: mr?.state ?? "",
    session,
  };
}

export type BuildInput = {
  projectId: number;
  plans: PlanEntry[];
  mrs: TreeMr[];
  sessions: ConsoleSessionRef[];
};

export function buildSpecRuns(input: BuildInput): SpecRun[] {
  const mrs = new Map(input.mrs.map((mr) => [mr.iid, mr]));
  // Sessions are named agency-<projectId>-<iid>-<role>; index them by the MR
  // they belong to so a row can find its own agent.
  const sessions = new Map<string, ConsoleSessionRef>();
  for (const session of input.sessions) {
    const ref = parseAgencySessionName(session.name);
    if (!ref || ref.mrIid === "push") continue;
    sessions.set(`${input.projectId}-${ref.mrIid}`, session);
  }
  const epics = input.plans.filter((plan) => plan.kind === "epic");
  const tasks = input.plans.filter((plan) => plan.kind === "task");

  const specs = input.plans.filter((plan) => plan.kind === "spec");
  // A task can name a spec that has no SPEC.md file (a plan-only project); make
  // sure that run still exists instead of hiding the tasks.
  for (const plan of input.plans) {
    const slug = plan.specSlug;
    if (!slug) continue;
    if (!specs.some((spec) => spec.slug === slug)) {
      specs.push({
        path: `.slopkit/specs/${slug}/SPEC.md`,
        slug,
        kind: "spec",
        title: slug,
      });
    }
  }

  return specs
    .map((spec): SpecRun => {
      const ownEpics = epics
        .filter((epic) => epic.specSlug === spec.slug)
        .map((epic): EpicRow => {
          const children = tasks
            .filter((task) => task.parentSlug === epic.slug)
            .map((task) =>
              row(task, mrs, sessions, input.projectId)
            );
          const epicRow = row(epic, mrs, sessions, input.projectId);
          return {
            ...epicRow,
            tasks: children,
            merged: children.filter((t) => t.state === "merged").length,
            total: children.length,
          };
        });

      const knownParents = new Set(ownEpics.map((epic) => epic.slug));
      const orphans = tasks
        .filter((task) =>
          task.specSlug === spec.slug &&
          (!task.parentSlug || !knownParents.has(task.parentSlug))
        )
        .map((task) => row(task, mrs, sessions, input.projectId));

      const all = [...ownEpics.flatMap((epic) => epic.tasks), ...orphans];
      const specRow = row(spec, mrs, sessions, input.projectId);
      return {
        slug: spec.slug,
        title: spec.title || spec.slug,
        path: spec.path,
        sourceMrIid: specRow.mrIid,
        url: specRow.url,
        epics: ownEpics,
        orphans,
        counts: {
          merged: all.filter((t) => t.state === "merged").length,
          active: all.filter((t) =>
            t.state !== "merged" && t.status !== "" &&
            t.status !== STATUS.draft && t.status !== STATUS.blocked
          ).length,
          blocked: all.filter((t) => t.status === STATUS.blocked).length,
          total: all.length,
        },
      };
    })
    .sort((a, b) =>
      b.counts.total - a.counts.total || a.title.localeCompare(b.title)
    );
}

export function findSpecRun(runs: SpecRun[], slug: string): SpecRun | null {
  return runs.find((run) => run.slug === slug) ?? null;
}
