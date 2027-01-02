import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createDispatchIntents } from "./dispatch-intents.ts";

/**
 * The SQL of the Postgres store, against a real database when one answers.
 * Every row lives in a schema of this run's own, dropped afterwards: the test
 * DSN can be a shared database, and a claim there would take real wakes.
 */
const schema = `relay_intent_test_${process.pid}`;

async function poolOrNull(): Promise<Pool | null> {
  const dsn = process.env.KIT_TEST_DATABASE_URL;
  if (!dsn) return null;
  const admin = new Pool({ connectionString: dsn, max: 1, connectionTimeoutMillis: 3_000 });
  const unanswered = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), 3_000).unref();
  });
  const made = await Promise.race([
    admin.query(`create schema if not exists ${schema}`).then(() => true, () => null),
    unanswered,
  ]);
  await admin.end().catch(() => {});
  if (!made) return null;
  return new Pool({
    connectionString: dsn,
    max: 2,
    options: `-c search_path=${schema}`,
  });
}

const pool = await poolOrNull();

afterAll(async () => {
  if (!pool) return;
  await pool.query(`drop schema if exists ${schema} cascade`).catch(() => {});
  await pool.end();
});

const input = {
  handler: "",
  onGitHub: false,
  gitlabEvent: "Merge Request Hook",
  payload: { object_kind: "merge_request", project: { id: 42 } },
};

describe("dispatch intents (Postgres)", () => {
  it.skipIf(pool === null)("claims another process's unfinished rows once, within the age bounds", async () => {
    const a = createDispatchIntents(pool!, "a");
    const b = createDispatchIntents(pool!, "b");
    const lost = await a.begin({ ...input, subscriptionLine: "sub" });
    const done = await a.begin(input);
    await a.finish(done, "dispatched 1");
    const old = await a.begin(input);
    await pool!.query(
      "update relay_dispatch_intent set at = now() - interval '2 days' where id = $1",
      [old],
    );
    const mine = await b.begin(input);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(await a.claimUnfinished({ minAgeMs: 3_600_000, maxAgeMs: 86_400_000 })).toEqual([]);
    const claimed = await b.claimUnfinished({ minAgeMs: 10, maxAgeMs: 86_400_000 });
    expect(claimed.map((row) => row.id)).toEqual([lost]);
    expect(claimed[0]).toMatchObject({
      owner: "a",
      handler: "",
      onGitHub: false,
      gitlabEvent: "Merge Request Hook",
      payload: input.payload,
      subscriptionLine: "sub",
    });
    expect(await b.claimUnfinished({ minAgeMs: 10, maxAgeMs: 86_400_000 })).toEqual([]);

    await b.finish(lost, "dispatched 1");
    const { rows } = await pool!.query<{ id: string; outcome: string | null }>(
      "select id, outcome from relay_dispatch_intent where id = any($1)",
      [[lost, mine]],
    );
    expect(Object.fromEntries(rows.map((row) => [row.id, row.outcome]))).toEqual({
      [lost]: "dispatched 1",
      [mine]: null,
    });
  });
});
