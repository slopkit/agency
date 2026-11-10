/**
 * Collects console data with the signed-in user's token.
 *
 * Nothing here uses RELAY_GITLAB_TOKEN: what a person sees is what GitLab says
 * they may see. The only relay credential used is the runtime token, which
 * lists sessions the relay itself created.
 */
import type { GitLabMr } from "../../src/gitlab/client.ts";
import type { LabelEvent } from "../../src/gitlab/mr-history.ts";
import { countReviewTestRounds } from "../../src/gitlab/mr-history.ts";
import { HUMAN, parseMrStatus } from "../../src/gitlab/labels.ts";
import { MAX_REVIEW_TEST_ROUNDS } from "../../src/gitlab/mr-history.ts";
import {
  buildInbox,
  kindOf,
  roleFromSessionName,
  wantsRounds,
  type ConsoleMr,
  type ConsoleSessionRef,
  type Inbox,
} from "./inbox.ts";

export type ProjectRef = { id: number; path: string; name: string };

export type RuntimeSessionRef = { name?: string; status: string };

export type CollectDeps = {
  projects(token: string): Promise<ProjectRef[]>;
  mrs(projectId: number, token: string): Promise<GitLabMr[]>;
  labelEvents(
    projectId: number,
    mrIid: number,
    token: string,
  ): Promise<LabelEvent[]>;
  sessions(): Promise<RuntimeSessionRef[]>;
};

const SESSION_NAME = /^agency-(?<project>[^-]+)-(?<iid>\d+|push)-(?<role>[a-z]+)$/;

export function indexSessions(
  sessions: RuntimeSessionRef[],
): Map<string, ConsoleSessionRef> {
  const out = new Map<string, ConsoleSessionRef>();
  for (const session of sessions) {
    const name = session.name;
    if (!name) continue;
    const match = name.match(SESSION_NAME);
    const iid = match?.groups?.iid;
    const project = match?.groups?.project;
    if (!iid || !project || iid === "push") continue;
    out.set(`${project}-${iid}`, {
      name,
      role: roleFromSessionName(name) || "agent",
      status: session.status,
    });
  }
  return out;
}

export function toConsoleMr(
  mr: GitLabMr,
  project: ProjectRef,
  session: ConsoleSessionRef | null,
  rounds: number | null,
): ConsoleMr {
  return {
    projectId: project.id,
    projectPath: project.path,
    iid: mr.iid,
    title: mr.title,
    webUrl: mr.web_url,
    sourceBranch: mr.source_branch,
    kind: kindOf(mr.labels || []),
    status: parseMrStatus(mr.labels || []) ?? "",
    question: (mr.labels || []).includes(HUMAN.question),
    rounds,
    roundBudget: MAX_REVIEW_TEST_ROUNDS,
    session,
    updatedAt: null,
  };
}

export type CollectOptions = {
  token: string;
  /** Cap the number of projects read per request; newest first in GitLab. */
  maxProjects?: number;
  /** Only read rounds for this many MRs (label events are one call each). */
  maxRoundLookups?: number;
};

export type CollectResult = {
  inbox: Inbox;
  projects: ProjectRef[];
};

export async function collectInbox(
  deps: CollectDeps,
  options: CollectOptions,
): Promise<CollectResult> {
  const projects = await deps.projects(options.token);
  const limited = options.maxProjects
    ? projects.slice(0, options.maxProjects)
    : projects;
  const sessions = indexSessions(await deps.sessions().catch(() => []));

  const rows = await Promise.all(limited.map(async (project) => {
    const mrs = await deps.mrs(project.id, options.token).catch(() => []);
    return mrs
      .filter((mr) => kindOf(mr.labels || []) !== "other")
      .map((mr) => toConsoleMr(
        mr,
        project,
        sessions.get(`${project.id}-${mr.iid}`) ?? null,
        null,
      ));
  }));

  const all = rows.flat();
  let lookups = options.maxRoundLookups ?? 12;
  await Promise.all(all.map(async (mr) => {
    if (!wantsRounds(mr.status) || lookups <= 0) return;
    lookups -= 1;
    try {
      const events = await deps.labelEvents(mr.projectId, mr.iid, options.token);
      mr.rounds = countReviewTestRounds(events).rounds;
    } catch {
      mr.rounds = null;
    }
  }));

  return { inbox: buildInbox(all), projects: limited };
}
