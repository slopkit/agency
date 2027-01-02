import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REDRIVE_PATH } from "../src/integration/stall-redrive.ts";
import { createTenantRegistry } from "../src/tenants/registry.ts";
import type { SecretStore } from "../src/tenants/secrets.ts";
import type { TenantStore } from "../src/tenants/store.ts";
import type { Tenant } from "../src/tenants/types.ts";
import {
  createMemoryDispatchIntents,
  type DispatchIntent,
  type MemoryIntentRow,
} from "./dispatch-intents.ts";
import type { TriggerInput } from "./dispatch.ts";
import { resetWakeWaits } from "./runtime-wait.ts";
import { createRelayHandler, createRelayRouter, type RelayDeps } from "./server.ts";
import {
  inflightCount,
  RECOVERY_MAX_AGE_MS,
  resetDrain,
  shutdownRelay,
} from "./shutdown.ts";
import { mockReqRes, mockRuntimeClient, resetRelayState } from "./test-support.ts";

const HOOK_ENV: NodeJS.ProcessEnv = {
  GITLAB_TOKEN: "test-token",
  GITLAB_HOST: "gitlab.example",
  RIG_RUNTIME_URL: "https://rig.example",
  RIG_RUNTIME_TOKEN: "rig-token",
  KIT_WEBHOOK_TOKEN: "test-token",
};

/** bot-developer moves !4 to review: the wake the 01-01 deploy lost. */
const readyForReview = {
  object_kind: "merge_request",
  project: { id: 42, default_branch: "main" },
  object_attributes: {
    action: "update",
    id: 1002,
    iid: 4,
    labels: [{ title: "kit::task" }, { title: "status::ready-for-review" }],
  },
  changes: {
    labels: {
      previous: [{ title: "kit::task" }, { title: "status::ready" }],
      current: [{ title: "kit::task" }, { title: "status::ready-for-review" }],
    },
  },
};

const quiet: RelayDeps = {
  preflight: async (work) => ({ skip: false, message: work.message, priorSuccessAt: null }),
  resolveClone: async () => ({ cloneUrl: "https://gitlab.example/g/p.git", branch: "main" }),
  fetchPreviousNoteAuthor: async () => null,
  recordSession: async () => {},
  notifyFailure: async () => {},
};

function post(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  body: unknown = readyForReview,
  url = "/hooks/gitlab",
) {
  const { req, res, done } = mockReqRes(body, "POST", url, {
    "x-gitlab-token": "test-token",
    "x-gitlab-event": "Merge Request Hook",
  });
  return { handled: handler(req, res), done };
}

/** A trigger that holds until the test lets it go. */
function heldTrigger() {
  const mock = mockRuntimeClient();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { entered: 0 };
  mock.client.trigger = async (input: TriggerInput) => {
    state.entered += 1;
    await held;
    mock.triggered.push(input);
    return { ok: true, status: 202, session: input.sessionName };
  };
  /** Resolves once the dispatch is inside the trigger. */
  const inTrigger = () =>
    vi.waitFor(() => expect(state.entered).toBe(1), { timeout: 10_000 });
  return { mock, release: () => release(), inTrigger };
}

/** Let the stop reach its wait. */
async function settle() {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function emptyRegistry(tenants: Tenant[] = []) {
  const store = { list: () => Promise.resolve(tenants) } as unknown as TenantStore;
  return createTenantRegistry({ env: {}, store });
}

const secrets: SecretStore = { get: (ref) => Promise.resolve(`value-of-${ref}`) };

afterEach(() => {
  resetDrain();
  resetWakeWaits();
  resetRelayState();
});

describe("durable dispatch", () => {
  it("records the wake before the dispatch and finishes it when the trigger settles", async () => {
    const intents = createMemoryDispatchIntents({ owner: "a" });
    const { mock, release, inTrigger } = heldTrigger();
    const handler = createRelayHandler(HOOK_ENV, {
      ...quiet,
      client: mock.client,
      dispatchIntents: intents,
    });
    const { handled, done } = post(handler);
    expect((await done).status).toBe(204);
    await inTrigger();
    expect(intents.rows).toHaveLength(1);
    expect(intents.rows[0]).toMatchObject({ handler: "", onGitHub: false, owner: "a" });
    expect(intents.rows[0]?.finishedAt).toBeUndefined();
    release();
    await handled;
    expect(intents.rows[0]?.outcome).toBe("dispatched 1");
  });

  it("resends a wake the previous relay took and never finished, once", async () => {
    const rows: MemoryIntentRow[] = [];
    // Relay A acks and dies inside the trigger: the hold is never released.
    const dying = heldTrigger();
    const a = createRelayHandler(HOOK_ENV, {
      ...quiet,
      client: dying.mock.client,
      dispatchIntents: createMemoryDispatchIntents({ owner: "a", rows }),
    });
    const { done } = post(a);
    expect((await done).status).toBe(204);
    await dying.inTrigger();
    expect(dying.mock.triggered).toEqual([]);

    // Relay B starts and looks a few minutes later.
    const later = Date.now() + 6 * 60_000;
    const b = createMemoryDispatchIntents({ owner: "b", rows, now: () => later });
    const mock = mockRuntimeClient();
    const router = createRelayRouter(
      HOOK_ENV,
      { ...quiet, client: mock.client, dispatchIntents: b },
      { registry: emptyRegistry(), secrets },
    );
    expect(await router.recover()).toBe(1);
    expect(mock.triggered).toHaveLength(1);
    expect(mock.triggered[0]?.sessionName).toBe("agency-42-4-reviewer");
    expect(rows[0]).toMatchObject({ outcome: "dispatched 1" });

    // A second look, or a second relay, sends nothing again.
    expect(await router.recover()).toBe(0);
    expect(mock.triggered).toHaveLength(1);
  });

  it("leaves the preflight to decide on a resent wake", async () => {
    const rows: MemoryIntentRow[] = [{
      id: "old-1",
      at: new Date(Date.now() - 10 * 60_000).toISOString(),
      owner: "a",
      handler: "",
      onGitHub: false,
      gitlabEvent: "Merge Request Hook",
      payload: readyForReview,
    }];
    const mock = mockRuntimeClient();
    const router = createRelayRouter(
      HOOK_ENV,
      {
        ...quiet,
        // The reviewer already answered after the lost wake.
        preflight: async () => ({ skip: true, reason: "already answered" }),
        client: mock.client,
        dispatchIntents: createMemoryDispatchIntents({ owner: "b", rows }),
      },
      { registry: emptyRegistry(), secrets },
    );
    expect(await router.recover()).toBe(1);
    expect(mock.triggered).toEqual([]);
    expect(rows[0]?.finishedAt).toBeDefined();
    expect(rows[0]?.resumedAt).toBeDefined();
  });

  it("skips finished, claimed, too-young, too-old and its own rows", async () => {
    const now = Date.now();
    const at = (msAgo: number) => new Date(now - msAgo).toISOString();
    const base = {
      handler: "",
      onGitHub: false,
      gitlabEvent: "Merge Request Hook",
      payload: readyForReview,
    };
    const rows: MemoryIntentRow[] = [
      { ...base, id: "finished", owner: "a", at: at(10 * 60_000), finishedAt: at(9 * 60_000), outcome: "dispatched 1" },
      { ...base, id: "claimed", owner: "a", at: at(10 * 60_000), resumedAt: at(60_000) },
      { ...base, id: "young", owner: "a", at: at(5_000) },
      { ...base, id: "old", owner: "a", at: at(RECOVERY_MAX_AGE_MS + 60_000) },
      { ...base, id: "mine", owner: "b", at: at(10 * 60_000) },
      { ...base, id: "lost", owner: "a", at: at(10 * 60_000) },
    ];
    const mock = mockRuntimeClient();
    const router = createRelayRouter(
      HOOK_ENV,
      {
        ...quiet,
        client: mock.client,
        dispatchIntents: createMemoryDispatchIntents({ owner: "b", rows, now: () => now }),
      },
      { registry: emptyRegistry(), secrets },
    );
    expect(await router.recover()).toBe(1);
    expect(rows.filter((row) => row.resumedAt && row.id !== "claimed").map((row) => row.id))
      .toEqual(["lost"]);
    expect(mock.triggered).toHaveLength(1);
  });

  it("resends a stored connection's wake through that connection's handler", async () => {
    const acme: Tenant = {
      id: "acme",
      name: "Acme",
      connections: [{
        id: "acme-default",
        tenantId: "acme",
        forge: "gitlab",
        apiUrl: "https://gitlab.acme.test/api/v4",
        webUrl: "https://gitlab.acme.test",
        identityMode: "single",
        shared: { username: "acme-bot", tokenRef: "bao://acme#token" },
        webhookSecretRef: "bao://acme#hook",
      }, {
        id: "acme-gl",
        tenantId: "acme",
        forge: "gitlab",
        apiUrl: "https://gitlab.acme.test/api/v4",
        webUrl: "https://gitlab.acme.test",
        identityMode: "single",
        shared: { username: "acme-bot", tokenRef: "bao://acme#token" },
        webhookSecretRef: "bao://acme#hook",
      }],
      runtimes: [{ name: "default", url: "https://rig.acme.test", tokenRef: "bao://acme#rig" }],
    };
    const base = {
      owner: "a",
      at: new Date(Date.now() - 10 * 60_000).toISOString(),
      onGitHub: false,
      gitlabEvent: "Merge Request Hook",
      payload: readyForReview,
    };
    const rows: MemoryIntentRow[] = [
      { ...base, id: "acme", handler: "acme-gl" },
      { ...base, id: "gone", handler: "deleted-connection" },
    ];
    const resumed: Array<{ key: string | undefined; id: string }> = [];
    const router = createRelayRouter(
      {},
      { ...quiet, dispatchIntents: createMemoryDispatchIntents({ owner: "b", rows }) },
      {
        registry: emptyRegistry([acme]),
        secrets,
        handlerFor: (_env, deps) =>
          Object.assign(async () => {}, {
            resume: (intent: DispatchIntent) => {
              resumed.push({ key: deps.intentHandler, id: intent.id });
              return Promise.resolve();
            },
          }),
      },
    );
    expect(await router.recover()).toBe(2);
    expect(resumed).toEqual([{ key: "acme-gl", id: "acme" }]);
    expect(rows.find((row) => row.id === "gone")?.outcome).toBe(
      "failed: its connection is gone",
    );
  });
});

describe("shutdownRelay", () => {
  it("waits for the dispatch in flight, answers new hooks 503, then exits", async () => {
    const intents = createMemoryDispatchIntents({ owner: "a" });
    const { mock, release, inTrigger } = heldTrigger();
    const handler = createRelayHandler(HOOK_ENV, {
      ...quiet,
      client: mock.client,
      dispatchIntents: intents,
    });
    const first = post(handler);
    expect((await first.done).status).toBe(204);
    await inTrigger();
    expect(inflightCount()).toBe(1);

    const exit = vi.fn();
    const stopping = shutdownRelay({ exit, boundMs: 5_000, log: () => {} });
    await settle();
    expect(exit).not.toHaveBeenCalled();

    const second = post(handler);
    expect((await second.done).status).toBe(503);
    await second.handled;
    expect(intents.rows).toHaveLength(1);

    release();
    await stopping;
    expect(exit).toHaveBeenCalledWith(0);
    expect(mock.triggered).toHaveLength(1);
    expect(intents.rows[0]?.outcome).toBe("dispatched 1");
  });

  it("refuses a re-drive while it drains", async () => {
    const handler = createRelayHandler(HOOK_ENV, { ...quiet, dispatchIntents: null });
    void shutdownRelay({ exit: () => {}, log: () => {} });
    const { req, res, done } = mockReqRes(
      { projectId: "42", mrIid: 4, role: "reviewer" },
      "POST",
      REDRIVE_PATH,
      { "x-gitlab-token": "test-token" },
    );
    await handler(req, res);
    const answer = await done;
    expect(answer.status).toBe(503);
    expect(JSON.parse(answer.body)).toEqual({ outcome: "refused", reason: "relay restarting" });
  });

  it("exits at the bound and leaves the unfinished wake for the next relay", async () => {
    const intents = createMemoryDispatchIntents({ owner: "a" });
    const { mock, inTrigger } = heldTrigger();
    const handler = createRelayHandler(HOOK_ENV, {
      ...quiet,
      client: mock.client,
      dispatchIntents: intents,
    });
    const { done } = post(handler);
    await done;
    await inTrigger();
    const exit = vi.fn();
    const lines: string[] = [];
    await shutdownRelay({ exit, boundMs: 20, noteMs: 20, log: (line) => lines.push(line) });
    expect(exit).toHaveBeenCalledWith(0);
    expect(lines.at(-1)).toContain("1 dispatch(es) left for the next relay");
    expect(intents.rows[0]?.finishedAt).toBeUndefined();
  });

  it("exits at once with nothing in flight", async () => {
    const exit = vi.fn();
    await shutdownRelay({ exit, log: () => {} });
    expect(exit).toHaveBeenCalledWith(0);
  });
});
