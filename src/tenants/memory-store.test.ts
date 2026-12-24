import { describe, expect, it } from "vitest";
import { createMemoryTenantStore } from "./memory-store.ts";

describe("createMemoryTenantStore", () => {
  it("keeps an invite's runtime on a plain re-invite", async () => {
    const store = createMemoryTenantStore();
    await store.invite("Acme", "slopkit-shared", 7);
    await store.invite("acme");
    expect(await store.invitedAccount(7)).toMatchObject({ login: "acme", accountId: 7, runtime: "slopkit-shared" });
  });

  it("clears an invite's runtime on null and keeps it on undefined", async () => {
    const store = createMemoryTenantStore();
    await store.invite("acme", "slopkit-shared", 7);
    await store.invite("acme", undefined);
    expect((await store.invitedAccount(7))?.runtime).toBe("slopkit-shared");
    await store.invite("acme", null);
    expect((await store.invitedAccount(7))?.runtime).toBeUndefined();
    await store.invite("acme", "slopkit-other");
    expect((await store.invitedAccount(7))?.runtime).toBe("slopkit-other");
  });

  it("admits an invite by account id only: a login invited without one, or renamed, admits nobody else", async () => {
    const store = createMemoryTenantStore();
    await store.invite("acme");
    expect(await store.invitedAccount(7)).toBeNull();
    await store.invite("acme", undefined, 7);
    expect((await store.invitedAccount(7))?.login).toBe("acme");
    expect(await store.invitedAccount(8)).toBeNull();
  });

  it("records a request only for a waitlisted login", async () => {
    const store = createMemoryTenantStore();
    expect(await store.setWaitlistRequest("acme", { runtime: "own", url: "https://rig.acme.test" })).toBe(false);
    await store.putWaitlist({ login: "acme", installationId: 7 });
    expect(await store.setWaitlistRequest("acme", { runtime: "own", url: "https://rig.acme.test" })).toBe(true);
    expect((await store.waitlist())[0]).toMatchObject({ requestedRuntime: "own", requestedRuntimeUrl: "https://rig.acme.test" });
  });

  it("refuses a pasted token as a runtime reference", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await expect(store.putRuntime("gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: "rig_abc" }))
      .rejects.toThrow(/secret reference/);
  });
});
