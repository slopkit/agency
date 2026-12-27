/**
 * The guardian's one open-work lane per project.
 *
 * The guardian opens a `kit::protector` spec and merges it itself, and the
 * scaffolder then splits it into epics and tasks that run the whole developer,
 * reviewer and tester loop. A daily run that opens the next spec while the last
 * one's children are still in that loop only stacks work no person asked for,
 * so the lane stays held until every MR the previous spec produced has closed:
 *
 *   - an open `kit::protector` MR holds it (a spec not merged yet, or the
 *     layout migration);
 *   - an open `kit::epic` or `kit::task` MR holds it when its plan traces back,
 *     through `split_from_mr_iid`, to a `kit::protector` spec.
 *
 * The plan file's `split_from_mr_iid` is the only durable child → parent edge
 * (labels carry the kind, not the parent), so the walk reads the plan from the
 * default branch, where the split committed it, and falls back to the MR's own
 * branch.
 */
import type { Change, Forge } from "../forge/types.ts";
import { parseFrontmatter } from "../sync/frontmatter.ts";
import { KIT } from "./labels.ts";

/** The forge reads the lane check needs; tests pass a fake. */
export type GuardianLaneForge = Pick<
  Forge,
  "listOpenChangesByLabels" | "getChange" | "getFile"
>;

/** The MR holding the lane and why, for the refusal or the skip line. */
export type GuardianLaneHolder = { iid: number; reason: string };

/** A split → epic-split → task chain is three deep; stop well past that. */
const MAX_DEPTH = 5;

/** The plan file a `mr_open_draft` branch name points at, or null. */
export function planPathForBranch(branch: string): string | null {
  const epic = branch.match(/^plan\/epic\/(.+)$/);
  if (epic) return `.slopkit/plans/epics/${epic[1]}/plan.md`;
  const task = branch.match(/^plan\/(.+)$/);
  if (task) return `.slopkit/plans/tasks/${task[1]}/plan.md`;
  return null;
}

/** The MR this plan was split from, or null when its plan names none. */
async function splitFrom(
  forge: GuardianLaneForge,
  change: Change,
  defaultBranch: string,
): Promise<number | null> {
  const path = planPathForBranch(change.sourceBranch);
  if (!path) return null;
  for (const ref of [defaultBranch, change.sourceBranch]) {
    const text = await forge.getFile(path, ref);
    if (text === null) continue;
    const iid = Number(parseFrontmatter(text).frontmatter.split_from_mr_iid);
    if (Number.isInteger(iid) && iid > 0) return iid;
  }
  return null;
}

/** The open MR that holds the guardian's lane, or null when it is free. */
export async function guardianLaneHolder(
  forge: GuardianLaneForge,
  defaultBranch: string,
): Promise<GuardianLaneHolder | null> {
  const protector = await forge.listOpenChangesByLabels([KIT.protector]);
  if (protector.length > 0) {
    return { iid: protector[0].number, reason: `open ${KIT.protector} MR` };
  }

  // The guardian spec an MR descends from, or null when it is not one's.
  const cache = new Map<number, Promise<number | null>>();
  const guardianRoot = (iid: number, depth: number): Promise<number | null> => {
    let root = cache.get(iid);
    if (!root) {
      root = (async () => {
        if (depth > MAX_DEPTH) return null;
        const change = await forge.getChange(iid);
        if (change.labels.includes(KIT.protector)) return iid;
        const parent = await splitFrom(forge, change, defaultBranch);
        return parent === null ? null : guardianRoot(parent, depth + 1);
      })();
      cache.set(iid, root);
    }
    return root;
  };

  const children = [
    ...(await forge.listOpenChangesByLabels([KIT.epic])),
    ...(await forge.listOpenChangesByLabels([KIT.task])),
  ];
  for (const child of children) {
    const parent = await splitFrom(forge, child, defaultBranch);
    const root = parent === null ? null : await guardianRoot(parent, 1);
    if (root !== null) {
      return {
        iid: child.number,
        reason: `open child of ${KIT.protector} spec !${root}`,
      };
    }
  }
  return null;
}
