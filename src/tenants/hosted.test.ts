import { describe, expect, it } from "vitest";
import {
  admitAccount,
  hostedAppFromEnv,
  hostedTenantId,
  isHosted,
  relayDsnForSession,
  type HostedApp,
} from "./hosted.ts";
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
