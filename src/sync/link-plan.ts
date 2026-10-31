/**
 * Plan → MR matching for the one-time backfill.
 *
 * A plan file names its parent and its spec, but never its own merge request,
 * so existing plans cannot be joined to the MRs that describe them. This module
 * holds the matching rule: exact branch, then title as a confirmation. It never
 * guesses from a fuzzy match — an unmatched plan stays unmatched and is
 * reported.
 */

export type PlanKind = "milestone" | "epic" | "task" | "spec" | "unknown";

export type PlanFile = {
  path: string;
  slug: string;
  kind: PlanKind;
  title?: string;
};

export type CandidateMr = {
  iid: number;
  title: string;
  source_branch: string;
  state?: string;
};

/**
 * Titles are the confirmation, not the join, so the comparison ignores the
 * noise agents add: a Draft:/WIP: prefix and a kind prefix (`epic:`, `task:`,
 * `spec:`) that repeats what the plan already knows about itself.
 */
export function normalizeTitle(title: string, kind: PlanKind): string {
  let text = title.trim();
  for (;;) {
    const before = text;
    text = text.replace(/^(?:draft|wip):\s*/i, "").trim();
    if (kind !== "unknown" && kind !== "milestone") {
      text = text.replace(new RegExp(`^${kind}:\\s*`, "i"), "").trim();
    }
    if (text === before) return text;
  }
}

export type PlanMatch =
  | { kind: "linked"; mrIid: number; branch: string; confirmedByTitle: boolean }
  | { kind: "ambiguous"; branches: string[]; iids: number[] }
  | { kind: "unmatched"; branches: string[] };

/**
 * Branches `mr_open_draft` would have used, most likely first. Agents are free
 * to override the branch, so these are candidates, not proof.
 *
 * The alternates are not hypothetical: the real history has an epic on
 * `plan/<slug>` (!45), a spec on `plan/<slug>` (!91) and a spec on the bare
 * `<slug>` (!36), because whoever opened the MR chose the branch.
 */
export function planBranches(kind: PlanKind, slug: string): string[] {
  switch (kind) {
    case "epic":
      return [`plan/epic/${slug}`, `epic/${slug}`, `plan/${slug}`];
    case "task":
      return [`plan/${slug}`, `task/${slug}`];
    case "spec":
      return [`spec/${slug}`, `plan/${slug}`, slug];
    default:
      return [`plan/${slug}`, `spec/${slug}`];
  }
}

export function matchPlan(plan: PlanFile, mrs: CandidateMr[]): PlanMatch {
  const branches = planBranches(plan.kind, plan.slug);
  const onBranch = mrs.filter((mr) => branches.includes(mr.source_branch));
  if (onBranch.length === 0) return { kind: "unmatched", branches };
  const iids = [...new Set(onBranch.map((mr) => mr.iid))];
  if (iids.length > 1) {
    // Widening the candidates can put two MRs on the map (a spec on `plan/x`
    // and a later task on the same name). The plan's own title still settles
    // it: link when exactly one of them is titled like the plan, and refuse
    // otherwise rather than pick.
    const { title } = plan;
    const titled = title
      ? onBranch.filter(
          (mr) =>
            normalizeTitle(mr.title, plan.kind) ===
            normalizeTitle(title, plan.kind),
        )
      : [];
    const titledIids = [...new Set(titled.map((mr) => mr.iid))];
    if (titledIids.length !== 1) return { kind: "ambiguous", branches, iids };
    return {
      kind: "linked",
      mrIid: titledIids[0],
      branch: titled[0].source_branch,
      confirmedByTitle: true,
    };
  }

  const mr = onBranch[0];
  const confirmedByTitle = plan.title
    ? normalizeTitle(mr.title, plan.kind) ===
      normalizeTitle(plan.title, plan.kind)
    : false;
  return { kind: "linked", mrIid: mr.iid, branch: mr.source_branch, confirmedByTitle };
}
