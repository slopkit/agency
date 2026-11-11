/**
 * Collects spec runs with the signed-in user's token.
 *
 * Plans are read from the default branch: a spec run is made of merged plans.
 * A plan still on its MR branch has no tree entry until it merges, and that is
 * the honest answer rather than a guess.
 */
import type { KitFrontmatter } from "../../src/sync/frontmatter.ts";
import { parseAgencySessionName } from "../../src/runtime/session.ts";
import type { RuntimeSessionRef } from "./collect.ts";
import type { ConsoleSessionRef } from "./inbox.ts";
import {
  buildSpecRuns,
  toPlanEntry,
  type PlanEntry,
  type SpecRun,
  type TreeMr,
} from "./tree.ts";

export type SpecPlanFile = { path: string; frontmatter: KitFrontmatter };

export type SpecDeps = {
  plans(projectId: number, token: string): Promise<SpecPlanFile[]>;
  mrs(projectId: number, token: string): Promise<TreeMr[]>;
  sessions(): Promise<RuntimeSessionRef[]>;
};

export type CollectSpecsOptions = {
  projectId: number;
  token: string;
  /** Return only this spec; avoids building runs nobody asked for. */
  slug?: string;
};

function sessionRefs(sessions: RuntimeSessionRef[]): ConsoleSessionRef[] {
  const out: ConsoleSessionRef[] = [];
  for (const session of sessions) {
    if (typeof session.name !== "string" || !session.name) continue;
    out.push({
      name: session.name,
      role: parseAgencySessionName(session.name)?.role ?? "agent",
      status: session.status,
    });
  }
  return out;
}

export async function collectSpecRuns(
  deps: SpecDeps,
  options: CollectSpecsOptions,
): Promise<SpecRun[]> {
  const [files, mrs, sessions] = await Promise.all([
    deps.plans(options.projectId, options.token),
    deps.mrs(options.projectId, options.token),
    deps.sessions().catch(() => []),
  ]);

  const plans = files
    .map((file) => toPlanEntry(file.path, file.frontmatter))
    .filter((plan): plan is PlanEntry => plan !== null);

  const runs = buildSpecRuns({
    projectId: options.projectId,
    plans,
    mrs,
    sessions: sessionRefs(sessions),
  });

  return options.slug ? runs.filter((run) => run.slug === options.slug) : runs;
}
