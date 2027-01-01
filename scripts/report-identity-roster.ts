#!/usr/bin/env node
/**
 * Nightly roster assertion: every role the identity catalog declares must exist
 * on the forge and sit at the access ladder `accessForRole` asks for.
 *
 *   GITLAB_TOKEN=… node --experimental-strip-types scripts/report-identity-roster.ts \
 *     [--project slopkit/agency]
 *
 * One line per declared role in the trace, whether its user exists, its live
 * against declared group level, each declared direct project grant's live
 * against declared level, and its token variable's presence:
 *
 *   roster bot-steward: user=present group=20/20 projects=slopkit/agency:40/40,…
 *     token=present
 *   roster bot-indexer: user=absent group=0/40 token=present findings=user=absent
 *   roster bot-developer: user=present group=50/40 token=missing notes=group:50>40
 *
 * Findings are a declared role that is absent, or one below its declared level
 * (group or project). Live above declared is a note and never a finding. Token
 * presence is a note on the line and never a finding: `present` on 200,
 * `missing` on 404, `unknown` on 403 or a failed read, and no value is ever
 * read into output.
 *
 * Findings go to one ledger issue (label `kit::identity-roster`), opened on the
 * first bad run, commented on and rewritten when the finding set changes, and
 * closed by the first clean run. A clean run opens nothing. The job stays green
 * for any finding; it exits non-zero only when the roster itself cannot be read,
 * and then it touches no issue.
 */
import { AGENT_IDENTITIES, type AgentIdentity } from "../src/agents/identities.ts";
import { errorMessage } from "../src/errors.ts";
import { GitLabClient } from "../src/gitlab/client.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { createReportReadRetry } from "../src/gitlab/report-read.ts";
import {
  accessGet,
  findUserId,
  listGroupMembers,
  projectAccessLevel,
  type AccessCall,
} from "../src/integration/agent-access.ts";
import { flagValue } from "../src/util/cli-args.ts";
import { accessForRole } from "./ensure-agent-identities.ts";

/**
 * The report label the ledger issue carries. Deliberately not in
 * `LABEL_CATALOG`: it marks a report issue, not a work `kit::*` kind, so it
 * never dispatches an agent. Created on first use rather than shipped to every
 * project.
 */
export const ROSTER_LABEL = "kit::identity-roster";
const ROSTER_LABEL_COLOR = "#1D76DB";
const ROSTER_LABEL_DESCRIPTION =
  "Roles the identity catalog declares and the forge does not satisfy";

export const ROSTER_ISSUE_TITLE =
  "Declared roles missing from the forge or below their level";

export type VariablePresence = "present" | "missing" | "unknown";

export type ProjectGrade = { project: string; live: number; declared: number };

export type RoleGrade = {
  username: string;
  exists: boolean;
  group: { live: number; declared: number };
  /** Every declared direct project grant, live against declared. */
  projects: ProjectGrade[];
  token: VariablePresence;
  /** Gaps and absence, as short tokens for the trace line. */
  findings: string[];
  /** Live above declared, as short tokens for the trace line. */
  notes: string[];
};

/** One finding, with the stable key the ledger compares and the line it shows. */
export type Finding = { key: string; line: string };

/** Grade one role from the live answers. Pure. */
export function gradeRole(
  identity: AgentIdentity,
  exists: boolean,
  groupLive: number,
  projects: ProjectGrade[],
  groupDeclared: number,
  token: VariablePresence,
): RoleGrade {
  const findings: string[] = [];
  const notes: string[] = [];
  if (!exists) {
    findings.push("user=absent");
  } else {
    if (groupLive < groupDeclared) {
      findings.push(`group:${groupLive}<${groupDeclared}`);
    } else if (groupLive > groupDeclared) {
      notes.push(`group:${groupLive}>${groupDeclared}`);
    }
    for (const p of projects) {
      if (p.live < p.declared) {
        findings.push(`project:${p.project}:${p.live}<${p.declared}`);
      } else if (p.live > p.declared) {
        notes.push(`project:${p.project}:${p.live}>${p.declared}`);
      }
    }
  }
  return {
    username: identity.username,
    exists,
    group: { live: groupLive, declared: groupDeclared },
    projects,
    token,
    findings,
    notes,
  };
}

/** One trace line for one declared role. */
export function renderRoleLine(grade: RoleGrade): string {
  const parts = [
    `roster ${grade.username}:`,
    `user=${grade.exists ? "present" : "absent"}`,
    `group=${grade.group.live}/${grade.group.declared}`,
  ];
  if (grade.projects.length > 0) {
    parts.push(
      "projects=" +
        grade.projects.map((p) =>
          `${p.project}:${p.live}/${p.declared}`
        ).join(","),
    );
  }
  parts.push(`token=${grade.token}`);
  if (grade.findings.length > 0) {
    parts.push(`findings=${grade.findings.join(",")}`);
  }
  if (grade.notes.length > 0) parts.push(`notes=${grade.notes.join(",")}`);
  return parts.join(" ");
}

/** The findings one role contributes to the ledger, and its line for each. */
export function roleFindings(grade: RoleGrade): Finding[] {
  const { username } = grade;
  if (!grade.exists) {
    return [{
      key: `${username}:absent`,
      line: `\`${username}\` is declared and absent from the forge`,
    }];
  }
  const out: Finding[] = [];
  if (grade.group.live < grade.group.declared) {
    out.push({
      key: `${username}:group:${grade.group.live}<${grade.group.declared}`,
      line:
        `\`${username}\` group level ${grade.group.live} is below declared ${grade.group.declared}`,
    });
  }
  for (const p of grade.projects) {
    if (p.live < p.declared) {
      out.push({
        key: `${username}:project:${p.project}:${p.live}<${p.declared}`,
        line:
          `\`${username}\` ${p.project} level ${p.live} is below declared ${p.declared}`,
      });
    }
  }
  return out;
}

/** The comparison key the description carries: one line, findings only. */
export function rosterMarker(findings: readonly Finding[]): string {
  return `<!-- roster:${findings.map((f) => f.key).join(" | ")} -->`;
}

export function issueBody(findings: readonly Finding[]): string {
  return [
    rosterMarker(findings),
    "Roles the identity catalog declares that the forge does not have, or",
    "holds below the declared access level:",
    "",
    ...findings.map((f) => `- ${f.line}`),
    "",
    "This issue is maintained by the scheduled `identity-roster` job: it gains",
    "a comment when the set of findings changes and closes when a run finds none.",
  ].join("\n");
}

function issueComment(now: string, findings: readonly Finding[]): string {
  return [
    `Run at ${now} — ${findings.length} roster finding(s):`,
    "",
    ...findings.map((f) => `- ${f.line}`),
  ].join("\n");
}

/** Only what the ledger needs, so the lifecycle can be tested without HTTP. */
export type RosterIssueApi = {
  listOpenIssues(): Promise<Array<{ iid: number; description: string | null }>>;
  ensureLabel(): Promise<void>;
  createIssue(input: {
    title: string;
    description: string;
    labels: string[];
  }): Promise<{ iid: number }>;
  createIssueNote(issueIid: number, body: string): Promise<unknown>;
  updateIssue(issueIid: number, body: Record<string, unknown>): Promise<unknown>;
};

export type RosterIssueResult = {
  action: "created" | "commented" | "unchanged" | "closed" | "none";
  issueIid?: number;
};

/**
 * Keep the project's roster ledger in step with this run.
 *
 * - findings and no open issue → ensure the label exists, then create the issue
 *   (GitLab drops unknown labels silently, which would hide the issue from the
 *   next run and duplicate it every night).
 * - findings and an open issue recording the same finding set → no comment and
 *   no write.
 * - findings changed → comment the new set and rewrite the description marker.
 * - no findings and an open issue → close it; open nothing.
 */
export async function syncRosterIssue(
  api: RosterIssueApi,
  opts: { now: string; findings: readonly Finding[] },
): Promise<RosterIssueResult> {
  const open = await api.listOpenIssues();
  const existing = open[0];
  const { findings } = opts;
  if (findings.length === 0) {
    if (!existing) return { action: "none" };
    await api.updateIssue(existing.iid, { state_event: "close" });
    return { action: "closed", issueIid: existing.iid };
  }
  if (!existing) {
    await api.ensureLabel();
    const created = await api.createIssue({
      title: ROSTER_ISSUE_TITLE,
      description: issueBody(findings),
      labels: [ROSTER_LABEL],
    });
    return { action: "created", issueIid: created.iid };
  }
  if ((existing.description ?? "").includes(rosterMarker(findings))) {
    return { action: "unchanged", issueIid: existing.iid };
  }
  await api.createIssueNote(existing.iid, issueComment(opts.now, findings));
  await api.updateIssue(existing.iid, { description: issueBody(findings) });
  return { action: "commented", issueIid: existing.iid };
}

/**
 * The token variable's presence only.
 *
 * 200 is present, 404 missing, and 403 or a failed read is unknown: the group
 * token reads members but not group variables, so a refusal must not read as a
 * missing variable. The response body is discarded — no value ever reaches the
 * trace or the ledger.
 */
async function variablePresence(
  call: AccessCall,
  group: string,
  key: string,
): Promise<VariablePresence> {
  try {
    const { status } = await accessGet(
      call,
      `/groups/${encodeURIComponent(group)}/variables/${encodeURIComponent(key)}`,
    );
    if (status === 200) return "present";
    if (status === 404) return "missing";
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Read every declared role from the forge.
 *
 * A failure here — an unreadable user lookup, group member walk or project
 * member read — throws: the roster cannot be judged, so the caller exits
 * non-zero before touching the ledger.
 */
async function readRoster(
  call: AccessCall,
  group: string,
): Promise<RoleGrade[]> {
  const members = await listGroupMembers(call, group);
  const grades: RoleGrade[] = [];
  for (const identity of AGENT_IDENTITIES) {
    const declared = accessForRole(identity.role);
    const userId = await findUserId(call, identity.username);
    const exists = userId !== null;
    const groupLive = userId === null ? 0 : members.get(userId) ?? 0;
    const projects: ProjectGrade[] = [];
    for (const [project, want] of Object.entries(declared.projects)) {
      const live = userId === null
        ? 0
        : await projectAccessLevel(call, project, userId);
      projects.push({ project, live, declared: want });
    }
    const token = await variablePresence(call, group, identity.tokenVar);
    grades.push(
      gradeRole(identity, exists, groupLive, projects, declared.group, token),
    );
  }
  return grades;
}

export type RunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  /** `fetch` in production; tests stub the GitLab API. */
  fetchImpl?: typeof fetch;
  /** Fixed in tests for the ledger comment's timestamp. */
  now?: Date;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
  /** Injectable wait and jitter for the read retry, for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

export async function main({
  args,
  env,
  fetchImpl,
  now = new Date(),
  log = console.log,
  logError = console.error,
  sleep,
  random,
}: RunOptions): Promise<number> {
  const apiUrl = gitlabApiUrl(env, "pipeline");
  const token = gitlabToken(env);
  const group = env.KIT_IDENTITIES_GROUP || "slopkit";
  const project = flagValue(args, "project") || env.GITLAB_PROJECT ||
    env.CI_PROJECT_PATH || "";

  if (!token) {
    logError("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    return 1;
  }
  if (!project) {
    logError(
      "ERROR: pass --project <path> or set GITLAB_PROJECT (CI sets CI_PROJECT_PATH)",
    );
    return 1;
  }

  const fetchFn = fetchImpl ?? fetch;
  const retry = createReportReadRetry({
    log: (line) => log(line),
    ...(sleep ? { sleep } : {}),
    ...(random ? { random } : {}),
  });
  const call: AccessCall = { apiUrl, token, fetchFn, retry };
  let grades: RoleGrade[];
  try {
    grades = await readRoster(call, group);
  } catch (error) {
    logError(`ERROR: identity roster unreadable: ${errorMessage(error)}`);
    return 1;
  }

  for (const grade of grades) log(renderRoleLine(grade));
  const findings = grades.flatMap(roleFindings);
  log(
    `identity-roster: group=${group} roles=${grades.length} findings=${findings.length}`,
  );

  const client = new GitLabClient({
    apiUrl,
    projectId: project,
    token,
    fetchFn,
    retry,
  });
  const result = await syncRosterIssue({
    listOpenIssues: () => client.listOpenIssuesByLabels([ROSTER_LABEL]),
    ensureLabel: () =>
      client.ensureLabel(
        ROSTER_LABEL,
        ROSTER_LABEL_COLOR,
        ROSTER_LABEL_DESCRIPTION,
      ),
    createIssue: (input) => client.createIssue(input),
    createIssueNote: (iid, body) => client.createIssueNote(iid, body),
    updateIssue: (iid, body) => client.updateIssue(iid, body),
  }, { now: now.toISOString(), findings });
  log(
    `issue: ${result.action}${result.issueIid ? ` #${result.issueIid}` : ""}`,
  );
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main({
      args: process.argv.slice(2),
      env: process.env,
    });
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
