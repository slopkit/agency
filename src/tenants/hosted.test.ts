import { describe, expect, it } from "vitest";
import {
  admitAccount,
  hostedAdmins,
  hostedAppFromEnv,
  hostedRuntimesFromEnv,
  hostedTenantId,
  isHosted,
  ownRuntimeRef,
  relayDsnForSession,
  runtimeKind,
  setTenantRuntime,
  slopkitRegistration,
  type HostedApp,
} from "./hosted.ts";
import { createMemoryTenantStore } from "./memory-store.ts";
import type { TenantStore } from "./store.ts";
import type { Tenant } from "./types.ts";

const app: HostedApp = {
  appId: "1203344",
  slug: "slopkit-agency",
  keyRef: "bao://platform/github-app#private_key",
  webhookSecretRef: "bao://platform/github-app#webhook_secret",
  apiUrl: "https://api.github.com",
  webUrl: "https://github.com",
};

describe("hosted settings", () => {
  it("reads KIT_HOSTED as a switch", () => {
    expect(isHosted({ KIT_HOSTED: "1" })).toBe(true);
    expect(isHosted({ KIT_HOSTED: "true" })).toBe(true);
    expect(isHosted({ KIT_HOSTED: "0" })).toBe(false);
    expect(isHosted({})).toBe(false);
  });

  it("names what the App is missing", () => {
    expect(hostedAppFromEnv({ KIT_GITHUB_APP_ID: "1" })).toEqual({
      missing: ["KIT_GITHUB_APP_SLUG", "KIT_GITHUB_APP_KEY_REF", "KIT_GITHUB_APP_WEBHOOK_SECRET_REF"],
    });
    expect(hostedAppFromEnv({
      KIT_GITHUB_APP_ID: app.appId,
      KIT_GITHUB_APP_SLUG: app.slug,
      KIT_GITHUB_APP_KEY_REF: app.keyRef,
      KIT_GITHUB_APP_WEBHOOK_SECRET_REF: app.webhookSecretRef,
    })).toEqual(app);
  });

  it("keeps the relay's database from a hosted relay's sessions", () => {
    expect(relayDsnForSession({}, "postgres://x")).toBe("postgres://x");
    expect(relayDsnForSession({ KIT_HOSTED: "1" }, "postgres://x")).toBeUndefined();
  });

  it("lowercases the login into the tenant id and refuses one that does not fit", () => {
    expect(hostedTenantId("Acme-Corp")).toBe("gh-acme-corp");
    expect(() => hostedTenantId("acme_corp")).toThrow();
    expect(() => hostedTenantId("")).toThrow();
  });
});

describe("admitAccount", () => {
  function store(existing: Tenant[]) {
    const calls: string[] = [];
    const s = {
      list: () => Promise.resolve(existing),
      putTenant: (t: { id: string }) => Promise.resolve(void calls.push(`tenant ${t.id}`)),
      putConnection: (c: { id: string }) => Promise.resolve(void calls.push(`connection ${c.id}`)),
      setSuspended: (id: string, on: boolean) => Promise.resolve(!!calls.push(`suspended ${id} ${on}`)),
      removeWaitlist: (login: string) => Promise.resolve(!!calls.push(`unwait ${login}`)),
    };
    return { store: s as unknown as TenantStore, calls };
  }

  it("makes the tenant and its connection, and drops the waitlist row", async () => {
    const { store: s, calls } = store([]);
    expect(await admitAccount(s, app, "Acme-Corp")).toBe("gh-acme-corp");
    expect(calls).toEqual(["tenant gh-acme-corp", "connection gh-acme-corp", "unwait Acme-Corp"]);
  });

  it("keeps an existing tenant's name and runtimes, and lifts a suspension", async () => {
    const { store: s, calls } = store([{ id: "gh-acme-corp", name: "Acme", connections: [], runtimes: [], suspended: true }]);
    await admitAccount(s, app, "acme-corp");
    expect(calls).toEqual(["connection gh-acme-corp", "suspended gh-acme-corp false", "unwait acme-corp"]);
  });
});

const shared = {
  name: "shared", label: "SlopKit shared", url: "https://rig-runtime.slopkit.dev",
  tokenRef: "bao://platform/runtime/shared#token", triggerTokenRef: "bao://platform/runtime/shared#trigger",
};

describe("hostedRuntimesFromEnv", () => {
  it("reads the list", () => {
    expect(hostedRuntimesFromEnv({ KIT_HOSTED_RUNTIMES: JSON.stringify([shared]) })).toEqual([shared]);
  });
  it("is empty when unset", () => {
    expect(hostedRuntimesFromEnv({})).toEqual([]);
  });
  it("refuses a raw token and a bad name", () => {
    expect(() => hostedRuntimesFromEnv({ KIT_HOSTED_RUNTIMES: JSON.stringify([{ ...shared, tokenRef: "rig_x" }]) }))
      .toThrow(/KIT_HOSTED_RUNTIMES/);
    expect(() => hostedRuntimesFromEnv({ KIT_HOSTED_RUNTIMES: JSON.stringify([{ ...shared, name: "Bad Name" }]) }))
      .toThrow(/KIT_HOSTED_RUNTIMES/);
  });
});

describe("hostedAdmins", () => {
  it("lowercases and splits", () => {
    expect([...hostedAdmins({ KIT_HOSTED_ADMINS: " Wito-Dev, other " })]).toEqual(["wito-dev", "other"]);
  });
});

describe("setTenantRuntime", () => {
  it("replaces every runtime and sets the default", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await setTenantRuntime(store, "gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: ownRuntimeRef("gh-acme") });
    await setTenantRuntime(store, "gh-acme", slopkitRegistration(shared));
    const [tenant] = await store.list();
    expect(tenant?.runtimes.map((r) => r.name)).toEqual(["slopkit-shared"]);
    expect(tenant?.defaultRuntime).toBe("slopkit-shared");
    expect(runtimeKind(tenant!)).toEqual({ kind: "slopkit", name: "shared", host: "rig-runtime.slopkit.dev" });
  });

  it("clears with null", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await setTenantRuntime(store, "gh-acme", slopkitRegistration(shared));
    await setTenantRuntime(store, "gh-acme", null);
    const [tenant] = await store.list();
    expect(tenant?.runtimes).toEqual([]);
    expect(tenant?.defaultRuntime).toBeUndefined();
    expect(runtimeKind(tenant!)).toEqual({ kind: "none" });
  });
});

describe("admitAccount with a runtime", () => {
  it("attaches the runtime", async () => {
    const store = createMemoryTenantStore();
    const id = await admitAccount(store, app, "acme", slopkitRegistration(shared));
    const [tenant] = await store.list();
    expect(id).toBe("gh-acme");
    expect(tenant?.defaultRuntime).toBe("slopkit-shared");
  });

  it("keeps an existing runtime when none is given", async () => {
    const store = createMemoryTenantStore();
    await admitAccount(store, app, "acme", slopkitRegistration(shared));
    await admitAccount(store, app, "acme");
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
  });

  it("does not put an existing tenant back on the invite's runtime", async () => {
    const store = createMemoryTenantStore();
    await admitAccount(store, app, "acme", slopkitRegistration(shared));
    await setTenantRuntime(store, "gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: ownRuntimeRef("gh-acme") });
    await admitAccount(store, app, "acme", slopkitRegistration(shared));
    expect((await store.list())[0]?.defaultRuntime).toBe("own");
  });
});
