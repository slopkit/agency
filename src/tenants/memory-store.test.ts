import { describe, expect, it } from "vitest";
import { createMemoryTenantStore } from "./memory-store.ts";

describe("createMemoryTenantStore", () => {
  it("keeps an invite's runtime on a plain re-invite", async () => {
    const store = createMemoryTenantStore();
    await store.invite("Acme", "slopkit-shared");
    await store.invite("acme");
    expect(await store.inviteRuntime("ACME")).toBe("slopkit-shared");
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
