import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DAILY_LANES, kitJobNames } from "./daily-lanes.ts";

/**
 * The scheduled jobs live in two files: `templates/gitlab-ci/agentic.yml` for
 * child projects and `.gitlab-ci.yml` for this project's own maintenance jobs.
 * A check that read one of them would leave half the surface unowned.
 *
 * What this catches: a scheduled job renamed in the YAML keeps its gate but
 * drops out of its lane's `jobs`, so reconcile stops recognizing its row and the
 * next `ensure-*-schedule` run either leaves it deploying or deletes it as an
 * unattributable `kit:` row. Both are worse than a red test.
 */
const FILES = ["templates/gitlab-ci/agentic.yml", ".gitlab-ci.yml"];

type Job = { name: string; block: string };

/** Top-level keys as job blocks: a column-0 key, then its indented body. */
function jobsIn(file: string): Job[] {
  const lines = readFileSync(file, "utf8").split("\n");
  const jobs: Job[] = [];
  let current: { name: string; body: string[] } | null = null;
  for (const line of lines) {
    const key = /^([A-Za-z0-9_][A-Za-z0-9_.:-]*):\s*$/.exec(line);
    if (key) {
      if (current) jobs.push({ name: current.name, block: current.body.join("\n") });
      current = line.startsWith(".") || line.startsWith("spec:")
        ? null
        : { name: key[1], body: [] };
      continue;
    }
    current?.body.push(line);
  }
  if (current) jobs.push({ name: current.name, block: current.body.join("\n") });
  return jobs.filter((job) => job.block.includes("\n  script:"));
}

/** The gate a job's schedule rule asks for. */
function scheduleGate(job: Job): string | null {
  const match =
    /if: \$CI_PIPELINE_SOURCE == "schedule" && \$(KIT_RUN_[A-Z_]+) == "1"/
      .exec(job.block);
  return match ? match[1] : null;
}

const JOBS = FILES.flatMap(jobsIn);
const SCHEDULED = JOBS.map((job) => ({ ...job, gate: scheduleGate(job) }))
  .filter((job): job is Job & { gate: string } => job.gate !== null);

/** The agency's own maintenance schedule: no lane reconciles these. */
const MAINTENANCE_GATE = "KIT_RUN_MAINTENANCE";

describe("the schedule catalog covers the CI config", () => {
  it("finds the scheduled jobs in both files", () => {
    // If the parser stops finding them, every assertion below passes for the
    // wrong reason.
    expect(SCHEDULED.map((job) => job.name).sort()).toEqual([
      "cleanup-projects",
      "default-branch",
      "identity-roster",
      "kit:assert-secrets",
      "kit:documenter-sweep",
      "kit:guardian-review",
      "kit:indexer-review",
      "kit:janitor-review",
      "kit:refresh-webhooks",
      "stalled-merges",
      "steward-page",
      "steward-review",
      "webhook-deliveries",
    ]);
  });

  it("gates every scheduled job by exactly one lane's gate or by maintenance", () => {
    const laneGates = DAILY_LANES.map((lane) => lane.gate.key);
    for (const job of SCHEDULED) {
      expect(
        laneGates.includes(job.gate) || job.gate === MAINTENANCE_GATE,
        `${job.name} is gated by ${job.gate}, which no lane and no maintenance schedule names`,
      ).toBe(true);
    }
  });

  it("keeps every lane-gated job in exactly one lane, under that lane's gate", () => {
    const laneGates = DAILY_LANES.map((lane) => lane.gate.key);
    for (const job of SCHEDULED.filter((j) => laneGates.includes(j.gate))) {
      const owners = DAILY_LANES.filter((lane) => lane.jobs.includes(job.name));
      expect(owners, `${job.name} is owned by ${owners.length} lanes`).toHaveLength(1);
      expect(owners[0].gate.key).toBe(job.gate);
    }
  });

  it("defines every job a lane claims", () => {
    for (const lane of DAILY_LANES) {
      for (const name of lane.jobs) {
        expect(
          JOBS.some((job) => job.name === name),
          `${lane.label} claims ${name}, which neither CI file defines`,
        ).toBe(true);
      }
    }
  });

  it("names a scheduled job in the description of the lane that owns it", () => {
    // A lane's own description is the row reconcile keeps in place, so the job
    // that row exists to run has to be the one it names.
    for (const lane of DAILY_LANES) {
      const scheduled = SCHEDULED.filter((job) => job.gate === lane.gate.key);
      expect(scheduled).toHaveLength(1);
      expect(kitJobNames(lane.description)).toContain(scheduled[0].name);
      for (const name of kitJobNames(lane.description)) {
        expect(lane.jobs).toContain(name);
      }
    }
  });

  it("leaves the agency's own maintenance jobs to the maintenance schedule", () => {
    // These are this project's own nightly work; no lane's reconcile creates,
    // keeps, or deletes their row (the live one is `Daily maintenance
    // (cleanup + steward)`, which names no kit: job at all and is therefore
    // untouched by every reconcile).
    const maintenance = SCHEDULED.filter((job) => job.gate === MAINTENANCE_GATE)
      .map((job) => job.name)
      .sort();
    expect(maintenance).toEqual([
      "cleanup-projects",
      "default-branch",
      "identity-roster",
      "kit:assert-secrets",
      "stalled-merges",
      "steward-page",
      "steward-review",
      "webhook-deliveries",
    ]);
    const claimed = DAILY_LANES.flatMap((lane) => lane.jobs);
    for (const name of maintenance) {
      expect(claimed).not.toContain(name);
    }
  });
});
