/**
 * The daily lanes of this repo: one pipeline schedule each, and the `kit:` jobs
 * that schedule exists to run.
 *
 * A schedule is a row in GitLab, not a line in the YAML. It outlives the
 * bootstrap that created it: `slopkit/agency` carried
 * `Daily janitor survey (kit:janitor-survey)` with an empty variable list from
 * 2026-11-09, and every 07:03 it started a pipeline whose only jobs were
 * `deploy` and `wait` — a production rollout on an unchanged commit, one minute
 * before the pipeline that does the real work rolled it again. The survey job's
 * rules admit only a default-branch, non-schedule pipeline, so that row could
 * never run the work its description promised.
 *
 * Reconciliation cannot be keyed on the gate variable: the list endpoint returns
 * descriptions and no variables, and the row that caused this had no variables
 * at all. What every daily row does carry is the job name in its description, so
 * ownership is that name, checked against this catalog.
 *
 * A lane's exact description is the row it reconciles. Any other description
 * naming one of the lane's own jobs is a leftover from an older bootstrap and is
 * deleted. A description naming another lane's job belongs to that lane. A
 * description naming a `kit:` job no lane owns fails the reconcile, because a
 * name this repo cannot attribute is a row it should have removed rather than a
 * row to keep quietly. A description naming no `kit:` job is left alone: a
 * reconciler that deleted what it could not attribute would be the dangerous
 * kind.
 */

/** A schedule as the list endpoint returns it: an id and a description. */
export type ScheduleRef = { id: number; description?: string | null };

/** A schedule row's variable, as `POST …/variables` takes it. */
export type ScheduleVariable = { key: string; value: string };

export type DailyLane = {
  /** Names this lane in retry and log messages, e.g. `janitor`. */
  label: string;
  /** This lane's own row: exactly this description is reconciled in place. */
  description: string;
  /** Cron of this lane's row. */
  cron: string;
  /** Gate variable set on this lane's row, so other crons cannot trigger it. */
  gate: ScheduleVariable;
  /**
   * The jobs this lane runs on a schedule. A row naming one of them is this
   * lane's, whatever else its description says.
   */
  jobs: string[];
};

const guardian: DailyLane = {
  label: "guardian",
  description: "Daily guardian review (kit:guardian-review)",
  cron: "0 6 * * *",
  gate: { key: "KIT_RUN_GUARDIAN", value: "1" },
  jobs: ["kit:guardian-review"],
};

/**
 * The survey shares a name with the review on purpose. It is a janitor job, it
 * cannot run on a schedule, and a row described as the survey is therefore a
 * leftover of this lane — not an orphan the reconcile has to leave in place
 * because it cannot say whose it was.
 */
const janitor: DailyLane = {
  label: "janitor",
  description: "Daily janitor review (kit:janitor-review)",
  cron: "0 7 * * *",
  gate: { key: "KIT_RUN_JANITOR", value: "1" },
  jobs: ["kit:janitor-review", "kit:janitor-survey"],
};

/**
 * The documentation sweep runs after the janitor so the day's merges have
 * settled. Its job is the one thing the merge flow cannot do: catch a merge
 * that skipped the documentation step, and prune docs that went stale.
 */
const documenter: DailyLane = {
  label: "documenter",
  description: "Daily documentation sweep (kit:documenter-sweep)",
  cron: "0 8 * * *",
  gate: { key: "KIT_RUN_DOCS_SWEEP", value: "1" },
  jobs: ["kit:documenter-sweep"],
};

/** Runs an hour before the others so the daily crons do not collide. */
const webhook: DailyLane = {
  label: "webhook",
  description: "Daily relay webhook refresh (kit:refresh-webhooks)",
  cron: "0 5 * * *",
  gate: { key: "KIT_RUN_WEBHOOK_REFRESH", value: "1" },
  jobs: ["kit:refresh-webhooks"],
};

/**
 * The indexer runs before the other daily roles so the guardian and the janitor
 * read a page written the same morning. It owns no MR lane, so its schedule row
 * is the only trigger besides a manual run.
 */
const indexer: DailyLane = {
  label: "indexer",
  description: "Daily indexer review (kit:indexer-review)",
  cron: "0 5 * * *",
  gate: { key: "KIT_RUN_INDEXER", value: "1" },
  jobs: ["kit:indexer-review", "kit:indexer-map", "kit:indexer-survey"],
};

export const DAILY_LANES: readonly DailyLane[] = [
  documenter,
  indexer,
  guardian,
  janitor,
  webhook,
];

export const documenterLane = documenter;
export const indexerLane = indexer;
export const guardianLane = guardian;
export const janitorLane = janitor;
export const webhookLane = webhook;

/** `kit:janitor-review` and friends, as a description spells them. */
const KIT_JOB_NAME = /kit:[a-z0-9][a-z0-9_-]*/gi;

/**
 * The `kit:` job names a description carries, in order, without repeats.
 *
 * Descriptions here read `Daily janitor review (kit:janitor-review)`, and the
 * live maintenance row reads `Daily maintenance (cleanup + steward)` — the first
 * names a job, the second names none.
 */
export function kitJobNames(description: string | null | undefined): string[] {
  if (!description) return [];
  return [...new Set(description.match(KIT_JOB_NAME) ?? [])];
}

export type ScheduleLeftover = { schedule: ScheduleRef; job: string };
export type ScheduleForeign = ScheduleLeftover & { lane: string };

/** What one lane's reconcile does with the rows the project carries. */
export type ScheduleAttribution = {
  /** The row carrying this lane's exact description, the first of its copies. */
  own: ScheduleRef | null;
  /** Further copies of this lane's exact description. */
  duplicates: ScheduleRef[];
  /** Rows naming one of this lane's jobs under another description. */
  leftovers: ScheduleLeftover[];
  /** Rows naming another lane's job: untouched and unmentioned. */
  foreign: ScheduleForeign[];
  /** Rows naming a `kit:` job no lane owns: the reconcile fails on these. */
  unowned: ScheduleLeftover[];
  /** Rows naming no `kit:` job at all: untouched and silent. */
  unattributed: ScheduleRef[];
};

/**
 * Attribute every row to this lane, another lane, or nobody.
 *
 * Pure over the list endpoint's shape plus the catalog, so the rules are tested
 * without HTTP and reconcile stays one list call. A row naming this lane's job
 * and another lane's is this lane's: the job that would run is what the row is
 * for.
 */
export function attributeSchedules(
  schedules: readonly ScheduleRef[],
  lane: DailyLane,
  lanes: readonly DailyLane[] = DAILY_LANES,
): ScheduleAttribution {
  const own: ScheduleRef[] = [];
  const leftovers: ScheduleLeftover[] = [];
  const foreign: ScheduleForeign[] = [];
  const unowned: ScheduleLeftover[] = [];
  const unattributed: ScheduleRef[] = [];

  for (const schedule of schedules) {
    const description = schedule.description ?? null;
    if (description === lane.description) {
      own.push(schedule);
      continue;
    }
    const names = kitJobNames(description);
    if (names.length === 0) {
      unattributed.push(schedule);
      continue;
    }
    const mine = names.find((name) => lane.jobs.includes(name));
    if (mine) {
      leftovers.push({ schedule, job: mine });
      continue;
    }
    const claimed = names
      .map((name) => ({
        name,
        lane: lanes.find((other) =>
          other.label !== lane.label && other.jobs.includes(name)
        ),
      }))
      .find((candidate) => candidate.lane);
    if (claimed?.lane) {
      foreign.push({
        schedule,
        job: claimed.name,
        lane: claimed.lane.label,
      });
      continue;
    }
    unowned.push({ schedule, job: names[0] });
  }

  return {
    own: own[0] ?? null,
    duplicates: own.slice(1),
    leftovers,
    foreign,
    unowned,
    unattributed,
  };
}
