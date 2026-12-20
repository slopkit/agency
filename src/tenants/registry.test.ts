import { describe, expect, it } from "vitest";
import { createTenantRegistry } from "./registry.ts";
import type { TenantStore } from "./store.ts";
import type { Tenant } from "./types.ts";

const acme: Tenant = {
  id: "acme",
  name: "Acme",
  connections: [{
    id: "acme-gl",
    tenantId: "acme",
    forge: "gitlab",
    apiUrl: "https://gitlab.acme.test/api/v4",
    webUrl: "https://gitlab.acme.test",
    identityMode: "single",
    shared: { username: "agency", tokenRef: "bao://a#t" },
  }],
  runtimes: [
    { name: "cpu", url: "https://cpu.test", tokenRef: "bao://a#cpu" },
    { name: "gpu", url: "https://gpu.test", tokenRef: "bao://a#gpu" },
  ],
};

function store(tenants: Tenant[]): TenantStore & { reads: number } {
  const s = {
    reads: 0,
    list: () => {
      s.reads += 1;
      return Promise.resolve(tenants);
    },
  };
  return s as unknown as TenantStore & { reads: number };
}

describe("createTenantRegistry", () => {
  it("serves the env tenant alongside stored ones", async () => {
    const registry = createTenantRegistry({
      env: { RIG_RUNTIME_URL: "https://rig.test" },
      store: store([acme]),
    });
    expect((await registry.tenants()).map((t) => t.id)).toEqual(["default", "acme"]);
    expect((await registry.connection())?.id).toBe("gitlab");
    expect((await registry.connection("acme-gl"))?.tenantId).toBe("acme");
    expect(await registry.connection("nope")).toBeNull();
    const conn = await registry.connection("acme-gl");
    expect((await registry.tenantOf(conn!))?.name).toBe("Acme");
    expect((await registry.runtime("default")).url).toBe("https://rig.test");
  });

  it("lets a stored default tenant replace the env one", async () => {
    const registry = createTenantRegistry({
      env: {},
      store: store([{ ...acme, id: "default" }]),
    });
    expect((await registry.tenants()).map((t) => t.id)).toEqual(["default"]);
    expect((await registry.connection())?.id).toBe("acme-gl");
  });

  it("picks the named runtime, else the default, else the only one", async () => {
    const registry = createTenantRegistry({ env: {}, store: store([acme, {
      ...acme, id: "solo", runtimes: [acme.runtimes[0]!], connections: [],
    }]) });
    expect((await registry.runtime("acme", "gpu")).name).toBe("gpu");
    await expect(registry.runtime("acme")).rejects.toThrow(/no default runtime \(registered: cpu, gpu\)/);
    await expect(registry.runtime("acme", "tpu")).rejects.toThrow(/no runtime "tpu"/);
    expect((await registry.runtime("solo")).name).toBe("cpu");
    await expect(registry.runtime("ghost")).rejects.toThrow(/unknown tenant/);
  });

  it("caches reads for the window", async () => {
    let clock = 0;
    const s = store([acme]);
    const registry = createTenantRegistry({ env: {}, store: s, cacheMs: 100, now: () => clock });
    await registry.tenants();
    await registry.connection("acme-gl");
    expect(s.reads).toBe(1);
    clock = 150;
    await registry.tenants();
    expect(s.reads).toBe(2);
  });

  it("serves stored tenants only on a hosted relay", async () => {
    const registry = createTenantRegistry({
      env: { KIT_HOSTED: "1", RIG_RUNTIME_URL: "https://rig.test" },
      store: store([acme]),
    });
    expect((await registry.tenants()).map((t) => t.id)).toEqual(["acme"]);
    expect(await registry.connection()).toBeNull();
  });

  it("reads again after invalidate", async () => {
    const s = store([acme]);
    const registry = createTenantRegistry({ env: {}, store: s });
    await registry.tenants();
    registry.invalidate();
    await registry.tenants();
    expect(s.reads).toBe(2);
  });
});
