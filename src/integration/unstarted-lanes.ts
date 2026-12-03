/**
 * Which work merge requests sit on a status label no role ever answered.
 *
 * The stranded-merge question ("approved and nobody merges") reads the two
 * states *after* a person has signed off. `!229` was in neither: it sat on
 * `status::ready-for-review` for 18 h 42 m while the relay's three attempts to
 * wake the developer all answered 503, so no reviewer was ever asked, no
 * transcript exists, and every reader — the nightly report, the relay console,
 * `updated_at` — said it was being worked on. The one durable statement of who
 * owes the next move is the status label, and nothing compared it with the
 * question "did that role run?".
 *
 * This module is that comparison, and it is pure: the caller supplies the open
 * listing, the label events, the notes and the clock, so every rule below is a
 * unit test rather than a live query. Raising it as a finding is all it does —
 * the report names the stall in its ledger issue and writes nothing to the MR.
 */
import { roleFromLabels } from "../agents/identities.ts";
import { type AgentRole, HUMAN, STATUS } from "../gitlab/labels.ts";
import { isDispatchFailureNote } from "../relay/wake-delivery.ts";
import { isKitAgentReportNote, type NoteLike } from "./workflow-wait.ts";

/** One `add` (or `remove`) from an MR's label history. */
export type LaneLabelEvent = {
  action: "add" | "remove";
  label: string;
  createdAt: string;
};

/**
 * The moment the current status began: the label and the time it was added.
 *
 * Two status labels on one MR is a dirty state, not a question; the newest
 * `add` wins so the line the report prints and the age beside it describe the
 * same event.
 */
export type LaneClock = { label: string; at: string };

export type LaneNote = NoteLike & { created_at?: string };

/**
 * One open MR the report considered, with what GitLab answered about it.
 *
 * `clock` is null when the label history holds no `add` for a status the MR
 * carries, and `notes` is null when that read failed. Both are "unjudged", not
 * "old" and not "no work": the age *is* the finding's evidence here, and a
 * failure note or an unreadable thread must never be turned into a claim
 * nobody made.
 */
export type LaneCandidate = {
  iid: number;
  labels: readonly string[];
  clock: LaneClock | null;
  /** Notes at or after the clock, newest first; null when unreadable. */
  notes: readonly LaneNote[] | null;
};

export type UnstartedLane = {
  iid: number;
  statusLabel: string;
  /**
   * The newest `add` of `statusLabel`, as GitLab sent it.
   *
   * The waiting period the nightly re-drive keys on: the label plus the moment
   * it was set. The age beside it moves every night and is not part of a key.
   */
  clockAt: string;
  /** The role the relay's own label rule picks, so it is the one that is late. */
  role: AgentRole;
  ageHours: number;
};

/** The verdict: the findings, and the candidates nobody could judge. */
export type UnstartedLaneReport = {
  findings: UnstartedLane[];
  /** iids whose label-event or note read failed, or whose clock is unrecorded. */
  unjudged: number[];
};

/**
 * The labels that say the MR waits on a person, not on an agent.
 *
 * `human::question` already blocks a merge and is cleared by a reply;
 * `status::blocked` is a person's stop that no agent may enter or leave. Naming
 * a role for either would be a guess about a merge request somebody is holding
 * on purpose.
 */
export function waitsOnAPerson(labels: readonly string[]): boolean {
  return labels.includes(HUMAN.question) || labels.includes(STATUS.blocked);
}

/**
 * Whether an MR belongs to this question at all: a work kind, a status, and no
 * human in the way.
 *
 * The status half is not a membership test against the labelled set — a host
 * may carry a `status::*` this package does not know — but the `status::`
 * namespace, so an MR a person left on an unfamiliar status is still a
 * candidate and the label rule then says whether it names a role.
 */
export function isLaneCandidate(labels: readonly string[]): boolean {
  if (waitsOnAPerson(labels)) return false;
  if (!labels.some((label) => label.startsWith("kit::"))) return false;
  return labels.some((label) => label.startsWith("status::"));
}

/** Times, not strings: a host may vary the sub-second precision. */
function atOrAfter(at: string | undefined, clock: string): boolean {
  if (at === undefined) return false;
  const time = Date.parse(at);
  return Number.isFinite(time) && time >= Date.parse(clock);
}

/**
 * The newest `add` of a status label the MR currently carries, or null.
 *
 * Only adds of labels it still has count: a status removed and then re-added is
 * the re-add, and a status it no longer carries says nothing about who owes the
 * next move. An MR labelled by hand before the host kept events has no add at
 * all, which is answered as "unrecorded" rather than as age zero.
 */
export function statusClock(
  labels: readonly string[],
  events: readonly LaneLabelEvent[],
): LaneClock | null {
  let newest: LaneClock | null = null;
  for (const event of events) {
    if (event.action !== "add") continue;
    if (!event.label.startsWith("status::")) continue;
    if (!labels.includes(event.label)) continue;
    const at = Date.parse(event.createdAt);
    if (!Number.isFinite(at)) continue;
    if (newest === null || at >= Date.parse(newest.at)) {
      newest = { label: event.label, at: event.createdAt };
    }
  }
  return newest;
}

/**
 * The newest `add` of one named label, as GitLab sent it, or null.
 *
 * `statusClock` answers "the newest status this MR carries". A stall names one
 * label — the approval — and needs *that* label's clock, so its sentence cannot
 * pair `status::approved` with another status label's timestamp, which is the
 * same class of wrong fact as naming the wrong blocker.
 */
export function newestAddOf(
  events: readonly LaneLabelEvent[],
  label: string,
): string | null {
  let newest: string | null = null;
  for (const event of events) {
    if (event.action !== "add") continue;
    if (event.label !== label) continue;
    const at = Date.parse(event.createdAt);
    if (!Number.isFinite(at)) continue;
    if (newest === null || at >= Date.parse(newest)) newest = event.createdAt;
  }
  return newest;
}

/**
 * The role's own word since the clock, as opposed to anything that merely
 * carries its name.
 *
 * A start note is posted before the read that takes minutes, so a role that
 * announced and then died is still a stall; the relay's dispatch-failure
 * sentence is excluded by body before authorship is weighed, because the poster
 * falls back to the documenter token and then the bot token when a role's PAT is
 * absent — so the note can be authored as the very role whose wake it reports.
 */
export function roleDidWorkSince(
  notes: readonly LaneNote[],
  role: string,
  clock: string,
): boolean {
  return notes.some((note) =>
    atOrAfter(note.created_at, clock) &&
    !isDispatchFailureNote(note.body) &&
    isKitAgentReportNote(note, role)
  );
}

function ageInHours(at: string, now: Date): number {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return 0;
  const hours = Math.floor((now.getTime() - time) / 3_600_000);
  // A clock skew between GitLab and the runner must not print "-1h".
  return hours > 0 ? hours : 0;
}

/**
 * The work merge requests whose status role has not shown up, oldest first.
 *
 * A candidate is a finding when all of these hold:
 *
 * - its labels name a role (`roleFromLabels`) — `kit::spec` at `status::ready`
 *   waits for a person to merge it, and naming an agent there would be a guess;
 * - that role wrote no report note since the status label's newest `add`, and
 *   the only notes that name it are not the relay's own failure sentence;
 * - the clock is at least `minAgeHours` old, in whole hours, using the same
 *   arithmetic as the approval question so the two horizons cannot disagree
 *   about the boundary. The horizon is this question's own input: the job
 *   passes a day to the approval question and this one defaults to twelve.
 *
 * Everything else is either judged and not a stall, or unjudged: a failed label
 * event read, a failed note read, and a status with no recorded `add` are
 * reported as unjudged so a partial pass says so instead of printing a clean
 * night.
 */
export function unstartedLanes(
  candidates: readonly LaneCandidate[],
  now: Date,
  minAgeHours: number,
): UnstartedLaneReport {
  const findings: UnstartedLane[] = [];
  const unjudged: number[] = [];
  for (const candidate of candidates) {
    if (!isLaneCandidate(candidate.labels)) continue;
    const role = roleFromLabels([...candidate.labels]);
    if (role === null) continue;
    if (candidate.clock === null || candidate.notes === null) {
      unjudged.push(candidate.iid);
      continue;
    }
    if (roleDidWorkSince(candidate.notes, role, candidate.clock.at)) continue;
    const ageHours = ageInHours(candidate.clock.at, now);
    if (ageHours < minAgeHours) continue;
    findings.push({
      iid: candidate.iid,
      statusLabel: candidate.clock.label,
      clockAt: candidate.clock.at,
      role,
      ageHours,
    });
  }
  findings.sort((a, b) => b.ageHours - a.ageHours || a.iid - b.iid);
  unjudged.sort((a, b) => a - b);
  return { findings, unjudged };
}

/**
 * One line per finding, then the total — including the clean case, which is the
 * report saying there is nothing to name. It never exits: the caller decides
 * whether a finding is fatal, and it is not.
 */
export function reportUnstartedLanes(
  findings: readonly UnstartedLane[],
  out: (line: string) => void,
): number {
  for (const lane of findings) {
    out(`lane !${lane.iid} ${lane.statusLabel} ${lane.role} ${lane.ageHours}h`);
  }
  out(`${findings.length} work merge request(s) with a status role that never ran`);
  return findings.length + 1;
}
