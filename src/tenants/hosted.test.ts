import { describe, expect, it } from "vitest";
import {
  admitAccount,
  hostedAdminProblems,
  hostedAdmins,
  hostedAppFromEnv,
  hostedRuntimesFromEnv,
  deliveryAccount,
  hostedAccountId,
  hostedTenantId,
  legacyHostedTenantId,
  refreshTenantName,
  waitlistedAccount,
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

  it("keys the tenant id on the account's numeric id, so a renamed login keeps its tenant", () => {
    expect(hostedTenantId({ id: 42, login: "Acme-Corp" })).toBe("gh-42");
    expect(hostedTenantId({ id: 42, login: "acme-renamed" })).toBe("gh-42");
    expect(() => hostedTenantId({ id: 42, login: "acme_corp" })).toThrow();
    expect(() => hostedTenantId({ id: 0, login: "acme" })).toThrow();
    expect(() => hostedTenantId({ id: Number.NaN, login: "acme" })).toThrow();
    expect(legacyHostedTenantId("Acme-Corp")).toBe("gh-acme-corp");
  });

  it("reads the account from a delivery", () => {
    expect(deliveryAccount({ installation: { account: { id: 7, login: "acme" } } })).toEqual({ id: 7, login: "acme" });
    expect(deliveryAccount({ repository: { owner: { id: 8, login: "acme" } } })).toEqual({ id: 8, login: "acme" });
    expect(deliveryAccount({ installation: { account: { login: "acme" } } })).toBeNull();
  });

  it("reads the account id of a hosted tenant id, and of nothing else", () => {
    expect(hostedAccountId("gh-42")).toBe(42);
    expect(hostedAccountId("gh-acme")).toBeNull();
    expect(hostedAccountId("gh-042")).toBeNull();
    expect(hostedAccountId("gh-99999999999999999999")).toBeNull();
    expect(hostedAccountId("acme")).toBeNull();
  });

  it("takes a waitlisted account's stored id and never guesses one from the login", () => {
    expect(waitlistedAccount({ login: "acme", accountId: 9 })).toEqual({ id: 9, login: "acme" });
    expect(waitlistedAccount({ login: "acme" })).toBeNull();
  });

  it("renames a tenant to the login its delivery names, keeping its runtime", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-42", name: "acme", defaultRuntime: "own" });
    expect(await refreshTenantName(store, (await store.list())[0]!, { id: 42, login: "acme-renamed" })).toBe(true);
    expect((await store.list())[0]).toMatchObject({ id: "gh-42", name: "acme-renamed", defaultRuntime: "own" });
    expect(await refreshTenantName(store, (await store.list())[0]!, { id: 42, login: "acme-renamed" })).toBe(false);
    // Another account's delivery never renames this tenant.
    expect(await refreshTenantName(store, (await store.list())[0]!, { id: 43, login: "acme" })).toBe(false);
    expect((await store.list())[0]?.name).toBe("acme-renamed");
  });
});

describe("admitAccount", () => {
  function store(existing: Tenant[]) {
    const calls: string[] = [];
    const s = {
      list: () => Promise.resolve(existing),
      removeTenant: (id: string) => Promise.resolve(!!calls.push(`remove ${id}`)),
      putTenant: (t: { id: string }) => Promise.resolve(void calls.push(`tenant ${t.id}`)),
      putConnection: (c: { id: string }) => Promise.resolve(void calls.push(`connection ${c.id}`)),
      setSuspended: (id: string, on: boolean) => Promise.resolve(!!calls.push(`suspended ${id} ${on}`)),
      removeWaitlist: (key: number | string) => Promise.resolve(!!calls.push(`unwait ${key}`)),
    };
    return { store: s as unknown as TenantStore, calls };
  }

  it("makes the tenant and its connection, and drops the waitlist row", async () => {
    const { store: s, calls } = store([]);
    expect(await admitAccount(s, app, { id: 42, login: "Acme-Corp" })).toBe("gh-42");
    expect(calls).toEqual(["tenant gh-42", "connection gh-42", "unwait 42"]);
  });

  it("keeps an existing tenant's runtimes, renames it to the current login, and lifts a suspension", async () => {
    const { store: s, calls } = store([{ id: "gh-42", name: "Acme", connections: [], runtimes: [], suspended: true }]);
    await admitAccount(s, app, { id: 42, login: "acme-corp" });
    expect(calls).toEqual(["tenant gh-42", "connection gh-42", "suspended gh-42 false", "unwait 42"]);
    const { store: same, calls: sameCalls } = store([{ id: "gh-42", name: "acme-corp", connections: [], runtimes: [] }]);
    await admitAccount(same, app, { id: 42, login: "acme-corp" });
    expect(sameCalls).toEqual(["connection gh-42", "suspended gh-42 false", "unwait 42"]);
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
  it("reads <login>:<id> entries and matches on the id", () => {
    expect([...hostedAdmins({ KIT_HOSTED_ADMINS: " wito-dev:1234, b:99 " })]).toEqual([1234, 99]);
  });
  it("refuses a bare login, a bare number and a bad id: they admit nobody", () => {
    expect([...hostedAdmins({ KIT_HOSTED_ADMINS: "wito-dev, 99, x:0, x:12a, :5" })]).toEqual([]);
  });
  it("names every refused entry, and an empty list, for the startup warning", () => {
    expect(hostedAdminProblems({ KIT_HOSTED: "1", KIT_HOSTED_ADMINS: "wito-dev:1, 99" })).toEqual([
      expect.stringContaining('"99" is not <login>:<numeric GitHub user id>'),
    ]);
    expect(hostedAdminProblems({ KIT_HOSTED: "1", KIT_HOSTED_ADMINS: "99" })).toHaveLength(2);
    expect(hostedAdminProblems({ KIT_HOSTED: "1", KIT_HOSTED_ADMINS: "a:1" })).toEqual([]);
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

const acme = { id: 3, login: "acme" };

describe("admitAccount with a runtime", () => {
  it("attaches the runtime", async () => {
    const store = createMemoryTenantStore();
    const id = await admitAccount(store, app, acme, slopkitRegistration(shared));
    const [tenant] = await store.list();
    expect(id).toBe("gh-3");
    expect(tenant?.defaultRuntime).toBe("slopkit-shared");
  });

  it("keeps an existing runtime when none is given", async () => {
    const store = createMemoryTenantStore();
    await admitAccount(store, app, acme, slopkitRegistration(shared));
    await admitAccount(store, app, acme);
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
  });

  it("does not put an existing tenant back on the invite's runtime", async () => {
    const store = createMemoryTenantStore();
    await admitAccount(store, app, acme, slopkitRegistration(shared));
    await setTenantRuntime(store, "gh-3", { name: "own", url: "https://rig.acme.test", tokenRef: ownRuntimeRef("gh-3") });
    await admitAccount(store, app, acme, slopkitRegistration(shared));
    expect((await store.list())[0]?.defaultRuntime).toBe("own");
  });
});
