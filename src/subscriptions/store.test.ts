import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSubscriptionStore, type SubscriptionStore } from "./store.ts";
import type { Subscription } from "./types.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kit-subs-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function sub(over: Partial<Subscription> = {}): Subscription {
  return {
    ownerSession: "agency-operator-c1",
    conversationId: "c1",
    projectId: "42",
    projectPath: "slopkit/agency",
    object: "pipeline",
    createdAt: "2026-10-14T00:00:00Z",
    ...over,
  };
}

/** A JSON store rooted at a fresh temp file, with no DSN in scope. */
function jsonStore(env: NodeJS.ProcessEnv = {}) {
  return createSubscriptionStore(env, { jsonPath: join(dir, "subscriptions.json") });
}

describe("subscription store (JSON adapter)", () => {
  it("adds a row and reports created", async () => {
    const store = jsonStore();
    const res = await store.add(sub());
    expect(res).toEqual({ ok: true, value: { created: true } });
    const list = await store.list("agency-operator-c1");
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.value).toHaveLength(1);
    expect(list.value[0].projectId).toBe("42");
  });

  it("is idempotent: a second identical add reports created false and keeps one row", async () => {
    const store = jsonStore();
    await store.add(sub());
    expect(await store.add(sub())).toEqual({
      ok: true,
      value: { created: false },
    });
    const list = await store.list("agency-operator-c1");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value).toHaveLength(1);
  });

  it("treats a pinned mrIid/ref as a different row", async () => {
    const store = jsonStore();
    await store.add(sub({ object: "mr", mrIid: 12 }));
    await store.add(sub({ object: "mr", mrIid: 13 }));
    await store.add(sub({ ref: "main" }));
    const list = await store.list("agency-operator-c1");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value).toHaveLength(3);
  });

  it("removes exactly the full tuple", async () => {
    const store = jsonStore();
    await store.add(sub({ object: "mr", mrIid: 12 }));
    await store.add(sub({ object: "mr", mrIid: 13 }));
    const res = await store.remove({
      ownerSession: "agency-operator-c1",
      projectId: "42",
      object: "mr",
      mrIid: 12,
    });
    expect(res).toEqual({ ok: true, value: { removed: 1 } });
    const list = await store.list("agency-operator-c1");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value).toHaveLength(1);
    expect(list.value[0].mrIid).toBe(13);
  });

  it("reports removed 0 for a tuple that is not stored", async () => {
    const store = jsonStore();
    const res = await store.remove({
      ownerSession: "agency-operator-c1",
      projectId: "42",
      object: "pipeline",
    });
    expect(res).toEqual({ ok: true, value: { removed: 0 } });
  });

  it("list filters by owner session", async () => {
    const store = jsonStore();
    await store.add(sub());
    await store.add(sub({ ownerSession: "agency-operator-c2" }));
    const list = await store.list("agency-operator-c1");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value).toHaveLength(1);
    expect(list.value[0].ownerSession).toBe("agency-operator-c1");
  });

  it("listByProject filters by project id", async () => {
    const store = jsonStore();
    await store.add(sub());
    await store.add(sub({ projectId: "99", ownerSession: "agency-operator-c2" }));
    const list = await store.listByProject("42");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value).toHaveLength(1);
    expect(list.value[0].projectId).toBe("42");
  });

  it("removeAll clears only that owner and reports the count", async () => {
    const store = jsonStore();
    await store.add(sub());
    await store.add(sub({ object: "mr", mrIid: 3 }));
    await store.add(sub({ ownerSession: "agency-operator-c2" }));
    expect(await store.removeAll("agency-operator-c1")).toEqual({
      ok: true,
      value: { removed: 2 },
    });
    const mine = await store.list("agency-operator-c1");
    if (!mine.ok) throw new Error(mine.reason);
    expect(mine.value).toHaveLength(0);
    const other = await store.list("agency-operator-c2");
    if (!other.ok) throw new Error(other.reason);
    expect(other.value).toHaveLength(1);
  });

  it("returns { ok: false } for a corrupt JSON file rather than throwing", async () => {
    const path = join(dir, "subscriptions.json");
    await writeFile(path, "{ not json", "utf8");
    const store = createSubscriptionStore({}, { jsonPath: path });
    const list = await store.list("agency-operator-c1");
    expect(list.ok).toBe(false);
    if (list.ok) return;
    expect(list.reason).toBeTruthy();
    // A second call must not silently succeed either.
    expect((await store.add(sub())).ok).toBe(false);
  });

  it("returns { ok: false } for a wrong-shaped JSON file rather than an empty list", async () => {
    const path = join(dir, "subscriptions.json");
    await writeFile(path, JSON.stringify({ somethingElse: [] }), "utf8");
    const store = createSubscriptionStore({}, { jsonPath: path });
    const list = await store.list("agency-operator-c1");
    expect(list.ok).toBe(false);
  });

  it("creates the parent directory on first write", async () => {
    const path = join(dir, "nested", "deeper", "subscriptions.json");
    const store = createSubscriptionStore({}, { jsonPath: path });
    expect((await store.add(sub())).ok).toBe(true);
    const raw = JSON.parse(await readFile(path, "utf8")) as {
      subscriptions: Subscription[];
    };
    expect(raw.subscriptions).toHaveLength(1);
  });
});

/**
 * The Postgres round-trip is the only test that proves the unique index makes a
 * repeat `add` non-created, so it runs whenever a DSN is present *and
 * reachable*. Presence alone is not enough: `FLUE_DATABASE_URL` is set in CI
 * jobs whose Postgres is not up (the tunnel DSN travels in the job env), and a
 * skipped test beats a red suite that says nothing about this code.
 */
async function postgresStoreOrNull(): Promise<SubscriptionStore | null> {
  if (!process.env.FLUE_DATABASE_URL && !process.env.DATABASE_URL) return null;
  const store = createSubscriptionStore(process.env);
  const probe = await store.list(`probe-${process.pid}`);
  return probe.ok ? store : null;
}

const pgStore = await postgresStoreOrNull();

describe("subscription store (Postgres adapter)", () => {
  it.skipIf(pgStore === null)(
    "round-trips add/list/remove and the unique index makes a repeat add non-created",
    async () => {
      const store = pgStore!;
      const row = sub({ ownerSession: `agency-operator-test-${process.pid}` });
      try {
        const first = await store.add(row);
        expect(first).toEqual({ ok: true, value: { created: true } });
        // The unique index — not the adapter — is what makes this idempotent.
        expect(await store.add(row)).toEqual({
          ok: true,
          value: { created: false },
        });
        const list = await store.list(row.ownerSession);
        if (!list.ok) throw new Error(list.reason);
        expect(list.value).toHaveLength(1);
        const removed = await store.remove({
          ownerSession: row.ownerSession,
          projectId: row.projectId,
          object: row.object,
        });
        expect(removed).toEqual({ ok: true, value: { removed: 1 } });
      } finally {
        await store.removeAll(row.ownerSession);
      }
    },
  );
});
