import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  claimNextJob,
  completeJob,
  enqueueJob,
  ensureQueueSchema,
  failJob,
  type QueueDb,
} from "./jobs.ts";

const schemaPath = join(dirname(fileURLToPath(import.meta.url)), "schema.sql");

function mockDb(
  handlers: {
    query?: (
      text: string,
      params?: unknown[],
    ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;
  } = {},
): QueueDb & { query: ReturnType<typeof vi.fn> } {
  const query = vi.fn(
    handlers.query ??
      (async () => ({ rows: [] as Record<string, unknown>[], rowCount: 0 })),
  );
  return { query };
}

const sampleJob = {
  projectId: "42",
  mrIid: 7,
  mrId: 1001,
  role: "developer",
  message: "please implement",
  reason: "human_note",
};

describe("ensureQueueSchema", () => {
  it("runs schema.sql against the client", async () => {
    const db = mockDb();
    await ensureQueueSchema(db);
    expect(db.query).toHaveBeenCalledTimes(1);
    const sql = String(db.query.mock.calls[0]?.[0]);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS kit_agent_jobs/i);
    expect(sql).toMatch(/UNIQUE.*\(project_id,\s*mr_iid,\s*role\)/is);
  });

  it("schema.sql file is present and idempotent-friendly", () => {
    const sql = readFileSync(schemaPath, "utf8");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS kit_agent_jobs/i);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS kit_agent_jobs_claim/i);
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS kit_agent_jobs_running/i,
    );
  });
});

describe("enqueueJob", () => {
  it("inserts a queued job and returns its id", async () => {
    const id = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
    const db = mockDb({
      query: async () => ({ rows: [{ id }], rowCount: 1 }),
    });

    const result = await enqueueJob(db, sampleJob);

    expect(result).toEqual({ id });
    expect(db.query).toHaveBeenCalledTimes(1);
    const [text, params] = db.query.mock.calls[0] as [string, unknown[]];
    expect(text).toMatch(/INSERT INTO kit_agent_jobs/i);
    expect(text).toMatch(/RETURNING id/i);
    expect(params).toEqual([
      sampleJob.projectId,
      sampleJob.mrIid,
      sampleJob.mrId,
      sampleJob.role,
      "agent",
      sampleJob.message,
      sampleJob.reason,
      false,
    ]);
  });

  it("passes mode wipe and coldStartHint", async () => {
    const db = mockDb({
      query: async () => ({
        rows: [{ id: "b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a11" }],
        rowCount: 1,
      }),
    });

    await enqueueJob(db, {
      ...sampleJob,
      role: "_wipe",
      mode: "wipe",
      coldStartHint: true,
      reason: "mr_closed",
      message: "wipe sandboxes",
    });

    const params = db.query.mock.calls[0]?.[1] as unknown[];
    expect(params?.[3]).toBe("_wipe");
    expect(params?.[4]).toBe("wipe");
    expect(params?.[7]).toBe(true);
  });

  it("accepts split and epic-split modes", async () => {
    const db = mockDb({
      query: async () => ({
        rows: [{ id: "c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a11" }],
        rowCount: 1,
      }),
    });

    await enqueueJob(db, {
      ...sampleJob,
      role: "scaffolder",
      mode: "split",
    });
    expect((db.query.mock.calls[0]?.[1] as unknown[])[4]).toBe("split");

    await enqueueJob(db, {
      ...sampleJob,
      role: "scaffolder",
      mode: "epic-split",
    });
    expect((db.query.mock.calls[1]?.[1] as unknown[])[4]).toBe("epic-split");
  });
});

describe("claimNextJob", () => {
  it("returns null when no claimable row", async () => {
    const db = mockDb({
      query: async () => ({ rows: [], rowCount: 0 }),
    });
    expect(await claimNextJob(db, "worker-1")).toBeNull();
  });

  it("claims oldest queued job with SKIP LOCKED and skips busy (project,mr,role)", async () => {
    const row = {
      id: "d3eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      project_id: "42",
      mr_iid: 7,
      mr_id: "1001",
      role: "developer",
      mode: "agent",
      message: "please implement",
      reason: "human_note",
      cold_start_hint: false,
      status: "running",
      worker_id: "worker-1",
      error: null,
      created_at: new Date("2026-08-30T10:00:00Z"),
      started_at: new Date("2026-08-30T10:01:00Z"),
      finished_at: null,
    };
    const db = mockDb({
      query: async () => ({ rows: [row], rowCount: 1 }),
    });

    const job = await claimNextJob(db, "worker-1");

    expect(job).toEqual({
      id: row.id,
      projectId: "42",
      mrIid: 7,
      mrId: 1001,
      role: "developer",
      mode: "agent",
      message: "please implement",
      reason: "human_note",
      coldStartHint: false,
      status: "running",
      workerId: "worker-1",
      error: null,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: null,
    });

    const [text, params] = db.query.mock.calls[0] as [string, unknown[]];
    expect(text).toMatch(/FOR UPDATE SKIP LOCKED/i);
    expect(text).toMatch(/status\s*=\s*'queued'/i);
    expect(text).toMatch(/status\s*=\s*'running'/i);
    expect(text).toMatch(/NOT EXISTS/i);
    expect(text).toMatch(/project_id/i);
    expect(text).toMatch(/mr_iid/i);
    expect(text).toMatch(/role/i);
    expect(params).toEqual(["worker-1"]);
  });
});

describe("completeJob / failJob", () => {
  it("marks job done", async () => {
    const db = mockDb({
      query: async () => ({ rows: [], rowCount: 1 }),
    });
    await completeJob(db, "d3eebc99-9c0b-4ef8-bb6d-6bb9bd380a11");
    const [text, params] = db.query.mock.calls[0] as [string, unknown[]];
    expect(text).toMatch(/UPDATE kit_agent_jobs/i);
    expect(text).toMatch(/status\s*=\s*'done'/i);
    expect(text).toMatch(/finished_at/i);
    expect(params).toEqual(["d3eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"]);
  });

  it("marks job failed with error", async () => {
    const db = mockDb({
      query: async () => ({ rows: [], rowCount: 1 }),
    });
    await failJob(
      db,
      "d3eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      "boom",
    );
    const [text, params] = db.query.mock.calls[0] as [string, unknown[]];
    expect(text).toMatch(/status\s*=\s*'failed'/i);
    expect(text).toMatch(/error/i);
    expect(params).toEqual([
      "d3eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      "boom",
    ]);
  });
});
