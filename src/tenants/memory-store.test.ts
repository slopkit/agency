import { describe, expect, it } from "vitest";
import { createMemoryTenantStore } from "./memory-store.ts";

describe("createMemoryTenantStore", () => {
  it("keeps an invite's runtime on a plain re-invite", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: 7, login: "Acme", runtime: "slopkit-shared" });
    await store.invite({ accountId: 7, login: "acme" });
    expect(await store.invitedAccount(7)).toMatchObject({ login: "acme", accountId: 7, runtime: "slopkit-shared" });
  });

  it("clears an invite's runtime on null and keeps it on undefined", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: 7, login: "acme", runtime: "slopkit-shared" });
    await store.invite({ accountId: 7, login: "acme" });
    expect((await store.invitedAccount(7))?.runtime).toBe("slopkit-shared");
    await store.invite({ accountId: 7, login: "acme", runtime: null });
    expect((await store.invitedAccount(7))?.runtime).toBeUndefined();
    await store.invite({ accountId: 7, login: "acme", runtime: "slopkit-other" });
    expect((await store.invitedAccount(7))?.runtime).toBe("slopkit-other");
  });

  it("keys invites by account id: a reclaimed login is another invite, not the first one's", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: 7, login: "acme", runtime: "slopkit-shared" });
    await store.invite({ accountId: 8, login: "acme" });
    expect(await store.invitedAccount(7)).toMatchObject({ login: "acme", runtime: "slopkit-shared" });
    expect(await store.invitedAccount(8)).toMatchObject({ login: "acme", accountId: 8 });
    expect(await store.uninvite(8)).toBe(true);
    expect(await store.invitedAccount(7)).not.toBeNull();
    await expect(store.invite({ accountId: 0, login: "acme" })).rejects.toThrow(/account id/);
    await expect(store.putWaitlist({ login: "acme", installationId: 0, accountId: 1 })).rejects.toThrow(/installation id/);
  });

  it("keys the waitlist by account id: a reclaimed login gets its own row", async () => {
    const store = createMemoryTenantStore();
    await store.putWaitlist({ login: "acme", installationId: 70, accountId: 7 });
    await store.setWaitlistRequest(7, { runtime: "slopkit-shared" });
    await store.putWaitlist({ login: "acme", installationId: 80, accountId: 8 });
    expect((await store.waitlist()).map((w) => [w.accountId, w.installationId, w.requestedRuntime])).toEqual([
      [7, 70, "slopkit-shared"], [8, 80, undefined],
    ]);
    expect(await store.removeWaitlist(8)).toBe(true);
    expect((await store.waitlist()).map((w) => w.accountId)).toEqual([7]);
  });

  it("records a request only for a waitlisted account", async () => {
    const store = createMemoryTenantStore();
    expect(await store.setWaitlistRequest(7, { runtime: "own", url: "https://rig.acme.test" })).toBe(false);
    await store.putWaitlist({ login: "acme", installationId: 70, accountId: 7 });
    expect(await store.setWaitlistRequest(7, { runtime: "own", url: "https://rig.acme.test" })).toBe(true);
    expect((await store.waitlist())[0]).toMatchObject({ requestedRuntime: "own", requestedRuntimeUrl: "https://rig.acme.test" });
  });

  it("refuses a pasted token as a runtime reference", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await expect(store.putRuntime("gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: "rig_abc" }))
      .rejects.toThrow(/secret reference/);
  });
});
