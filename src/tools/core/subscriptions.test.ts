import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ToolContext } from "../types.ts";
import { noStep } from "../step.ts";
import {
  resetSubscriptionStore,
  sessionSubscribeTool,
  sessionUnsubscribeTool,
  setSubscriptionStore,
} from "./subscriptions.ts";
import type { SubscriptionStore, StoreResult } from "../../subscriptions/store.ts";
import type { Subscription } from "../../subscriptions/types.ts";
import type { GitLabClient } from "../../gitlab/client.ts";
import { gitLabForge } from "../../forge/gitlab.ts";

const ctx: ToolContext = {
  role: "operator",
  projectId: "",
  mrIid: 0,
  forge: gitLabForge({} as GitLabClient),
  getCurrentLabels: () => Promise.resolve([]),
  getLabelEvents: () => Promise.resolve([]),
  applyStatusChange: () => Promise.resolve(),
};

/** Minimal in-memory store that mirrors the JSON adapter's contract. */
function fakeStore(over: Partial<SubscriptionStore> = {}): SubscriptionStore {
  const rows: Subscription[] = [];
  return {
    add(sub) {
      const dup = rows.find((r) =>
        r.ownerSession === sub.ownerSession && r.projectId === sub.projectId &&
        r.object === sub.object && (r.mrIid ?? 0) === (sub.mrIid ?? 0) &&
        (r.ref ?? "") === (sub.ref ?? "")
      );
      if (dup) return Promise.resolve({ ok: true, value: { created: false } });
      rows.push({ ...sub });
      return Promise.resolve({ ok: true, value: { created: true } });
    },
    remove() {
      return Promise.resolve({ ok: true, value: { removed: 1 } });
    },
    list(ownerSession) {
      return Promise.resolve({
        ok: true,
        value: rows.filter((r) => r.ownerSession === ownerSession),
      });
    },
    listByProject(projectId) {
      return Promise.resolve({
        ok: true,
        value: rows.filter((r) => r.projectId === projectId),
      });
    },
    removeAll() {
      return Promise.resolve({ ok: true, value: { removed: 2 } });
    },
    ...over,
  };
}

const env = process.env.KIT_SESSION_NAME;

beforeEach(() => {
  process.env.KIT_SESSION_NAME = "agency-operator-c1";
});

afterEach(() => {
  if (env === undefined) delete process.env.KIT_SESSION_NAME;
  else process.env.KIT_SESSION_NAME = env;
  resetSubscriptionStore();
});

describe("session_subscribe", () => {
  it("stores one row and returns the factual string", async () => {
    const store = fakeStore();
    setSubscriptionStore(store);
    const out = await sessionSubscribeTool(ctx, {
      project: "slopkit/agency",
      object: "pipeline",
      mrIid: undefined,
      ref: undefined,
    }, noStep);
    expect(out).toBe("subscribed: slopkit/agency pipeline");
    const list = await store.list("agency-operator-c1");
    if (!list.ok) throw new Error(list.reason);
    expect(list.value).toHaveLength(1);
    expect(list.value[0].projectId).toBe("slopkit/agency");
  });

  it("echoes a pinned target in the output", async () => {
    setSubscriptionStore(fakeStore());
    expect(
      await sessionSubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "mr",
        mrIid: 12,
      }, noStep),
    ).toBe("subscribed: slopkit/agency mr (id 12)");
  });

  it("says already subscribed on a repeat", async () => {
    setSubscriptionStore(fakeStore());
    const args = { project: "slopkit/agency", object: "pipeline" as const };
    expect(await sessionSubscribeTool(ctx, args, noStep)).toBe(
      "subscribed: slopkit/agency pipeline",
    );
    expect(await sessionSubscribeTool(ctx, args, noStep)).toBe(
      "already subscribed: slopkit/agency pipeline",
    );
  });

  it("returns the env error when KIT_SESSION_NAME is missing", async () => {
    delete process.env.KIT_SESSION_NAME;
    setSubscriptionStore(fakeStore());
    expect(
      await sessionSubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "pipeline",
      }, noStep),
    ).toBe(
      "error: no session name in env (KIT_SESSION_NAME): this session was not " +
        "started through an operator entry point",
    );
  });

  it("surfaces the store's error text", async () => {
    setSubscriptionStore(
      fakeStore({
        add: () => Promise.resolve({ ok: false, reason: "boom" }),
      }),
    );
    expect(
      await sessionSubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "pipeline",
      }, noStep),
    ).toBe("error: boom");
  });

  it("rejects a pin alongside object: all", async () => {
    setSubscriptionStore(fakeStore());
    expect(
      await sessionSubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "all",
        mrIid: 12,
      }, noStep),
    ).toContain("takes no mrIid or ref");
    expect(
      await sessionSubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "all",
        ref: "main",
      }, noStep),
    ).toContain("takes no mrIid or ref");
  });

  it("stores the canonical conversation id from the session name", async () => {
    const store = fakeStore();
    setSubscriptionStore(store);
    await sessionSubscribeTool(ctx, {
      project: "slopkit/agency",
      object: "pipeline",
    }, noStep);
    const list = await store.list("agency-operator-c1");
    if (!list.ok) throw new Error(list.reason);
    // `agency-operator-c1` is the Rig session; `bot-operator-c1` is the thread
    // id the relay reads. Both spellings come from one mapping.
    expect(list.value[0].conversationId).toBe("bot-operator-c1");
  });

  it("rejects a non-operator role through the ACL", async () => {
    setSubscriptionStore(fakeStore());
    await expect(
      sessionSubscribeTool({ ...ctx, role: "developer" }, {
        project: "slopkit/agency",
        object: "pipeline",
      }, noStep),
    ).rejects.toThrow(/not allowed/);
  });
});

describe("session_unsubscribe", () => {
  it("unsubscribes the exact tuple", async () => {
    setSubscriptionStore(fakeStore());
    expect(
      await sessionUnsubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "pipeline",
      }, noStep),
    ).toBe("unsubscribed: 1");
  });

  it("unsubscribe all returns the count", async () => {
    let allFor: string | undefined;
    setSubscriptionStore(
      fakeStore({
        removeAll: (owner) => {
          allFor = owner;
          return Promise.resolve({ ok: true, value: { removed: 2 } });
        },
      }),
    );
    expect(await sessionUnsubscribeTool(ctx, { all: true }, noStep)).toBe(
      "unsubscribed: 2",
    );
    expect(allFor).toBe("agency-operator-c1");
  });

  it("says not subscribed when the tuple is absent", async () => {
    setSubscriptionStore(
      fakeStore({
        remove: () => Promise.resolve({ ok: true, value: { removed: 0 } }),
      }),
    );
    expect(
      await sessionUnsubscribeTool(ctx, {
        project: "slopkit/agency",
        object: "pipeline",
      }, noStep),
    ).toBe("not subscribed: slopkit/agency pipeline");
  });

  it("surfaces a store failure", async () => {
    const failing: StoreResult<{ removed: number }> = {
      ok: false,
      reason: "boom",
    };
    setSubscriptionStore(fakeStore({ removeAll: () => Promise.resolve(failing) }));
    expect(await sessionUnsubscribeTool(ctx, { all: true }, noStep)).toBe(
      "error: boom",
    );
  });

  it("returns the env error when KIT_SESSION_NAME is missing", async () => {
    delete process.env.KIT_SESSION_NAME;
    setSubscriptionStore(fakeStore());
    expect(await sessionUnsubscribeTool(ctx, { all: true }, noStep)).toBe(
      "error: no session name in env (KIT_SESSION_NAME): this session was not " +
        "started through an operator entry point",
    );
  });
});
