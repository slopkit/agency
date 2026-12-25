import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { hostedRequest, pausesTimedRefresh, renderAdmin, renderPending, renderSettings } from "./hosted-views.js";

describe("hosted views", () => {
  it("pending: offers SlopKit runtimes and an own runtime form", () => {
    const html = renderPending({ accounts: [{ login: "bob", state: "pending", request: {} }], offered: [{ name: "shared", label: "SlopKit shared" }] });
    expect(html).toContain("Waiting for approval");
    expect(html).toContain('value="shared"');
    expect(html).toContain('name="url"');
  });

  it("settings: shows a SlopKit runtime read-only and offers only an own runtime", () => {
    const html = renderSettings({ accounts: [{ login: "bob", state: "approved", runtime: { kind: "slopkit", name: "shared", host: "rig-runtime.slopkit.dev" } }] });
    expect(html).toContain("Set by SlopKit");
    expect(html).not.toContain('name="slopkit"');
    expect(html).toContain('name="url"');
  });

  it("admin: waitlist rows start on the requested runtime", () => {
    const html = renderAdmin({
      waitlist: [{ login: "bob", installationId: 9, createdAt: "2026-12-20T00:00:00Z", requestedRuntime: "slopkit-shared" }],
      invites: [], tenants: [],
      offered: [{ id: "slopkit-shared", label: "SlopKit shared", host: "rig-runtime.slopkit.dev" }],
    });
    expect(html).toMatch(/<option value="slopkit-shared" selected>/);
  });

  it("escapes logins", () => {
    const html = renderAdmin({ waitlist: [{ login: "<x>", installationId: 1, createdAt: "" }], invites: [], tenants: [], offered: [] });
    expect(html).not.toContain("<x>");
  });

  it("admin: a tenant on its own runtime starts on Keep, and Keep sends nothing", () => {
    const html = renderAdmin({
      waitlist: [], invites: [],
      tenants: [{ id: "gh-acme", login: "acme", runtime: { kind: "own", name: "own", host: "rig.acme.test" } }],
      offered: [{ id: "slopkit-shared", label: "SlopKit shared", host: "rig-runtime.slopkit.dev" }],
    });
    expect(html).toMatch(/<option value="keep" selected>Keep their own runtime<\/option>/);
    const form = new FormData();
    form.set("runtime", "keep");
    expect(hostedRequest("set-slopkit", "acme", form, "gh-acme")).toBeNull();
    form.set("runtime", "");
    expect(hostedRequest("set-slopkit", "acme", form, "gh-acme")).toEqual({ path: "/api/hosted/admin/runtime", body: { tenantId: "gh-acme", runtime: null } });
    form.set("runtime", "slopkit-shared");
    expect(hostedRequest("set-slopkit", "acme", form, "gh-acme")).toEqual({ path: "/api/hosted/admin/runtime", body: { tenantId: "gh-acme", runtime: "slopkit-shared" } });
    expect(html).toContain('data-tenant="gh-acme"');
  });

  it("owner: forms carry the tenant id, and requests decide on it, not on the login", () => {
    const me = { accounts: [{ login: "acme", tenantId: "gh-30", state: "approved", runtime: { kind: "none" } }] };
    expect(renderSettings(me)).toContain('data-tenant="gh-30"');
    const form = new FormData();
    form.set("url", "https://rig.acme.test");
    form.set("token", "t");
    expect(hostedRequest("set-own", "acme", form, "gh-30")).toEqual({
      path: "/api/hosted/runtime", body: { tenantId: "gh-30", url: "https://rig.acme.test", token: "t" },
    });
    expect(hostedRequest("remove-runtime", "acme", new FormData(), "gh-30")).toEqual({ path: "/api/hosted/runtime/remove", body: { tenantId: "gh-30" } });
  });

  it("admin: approve and uninvite name the account id; a row from before ids cannot be approved", () => {
    const html = renderAdmin({
      waitlist: [{ login: "bob", installationId: 9, accountId: 77, createdAt: "t" }, { login: "old", installationId: 8, createdAt: "t" }],
      invites: [{ login: "carol", accountId: 88, createdAt: "t" }, { login: "dave", createdAt: "t" }],
      tenants: [], offered: [],
    });
    expect(html).toContain('data-action="approve" data-login="bob" data-tenant="gh-77"');
    expect(html).toContain('data-action="approve" data-login="old">');
    expect(html.match(/<button type="submit">Approve<\/button>/g)).toHaveLength(1);
    expect(html).toContain('data-action="uninvite" data-login="carol" data-tenant="gh-88"');
    const form = new FormData();
    form.set("runtime", "slopkit-shared");
    expect(hostedRequest("approve", "bob", form, "gh-77")).toEqual({ path: "/api/hosted/admin/approve", body: { accountId: 77, runtime: "slopkit-shared" } });
    expect(hostedRequest("approve", "old", form, undefined)).toBeNull();
    expect(hostedRequest("uninvite", "carol", new FormData(), "gh-88")).toEqual({ path: "/api/hosted/admin/uninvite", body: { accountId: 88 } });
    expect(hostedRequest("uninvite", "dave", new FormData(), undefined)).toEqual({ path: "/api/hosted/admin/uninvite", body: { login: "dave" } });
  });

  it("admin: a tenant without an own runtime has no Keep option", () => {
    const html = renderAdmin({
      waitlist: [], invites: [],
      tenants: [{ id: "gh-acme", login: "acme", runtime: { kind: "slopkit", name: "shared", host: "rig-runtime.slopkit.dev" } }],
      offered: [{ id: "slopkit-shared", label: "SlopKit shared", host: "rig-runtime.slopkit.dev" }],
    });
    expect(html).not.toContain('value="keep"');
    expect(html).toMatch(/<option value="slopkit-shared" selected>/);
  });

  it("pauses the timed refresh on the hosted views, where forms are filled in", () => {
    expect(pausesTimedRefresh("pending")).toBe(true);
    expect(pausesTimedRefresh("settings")).toBe(true);
    expect(pausesTimedRefresh("admin")).toBe(true);
    expect(pausesTimedRefresh("inbox")).toBe(false);
    expect(pausesTimedRefresh("inbox", { closest: (sel: string) => (sel === ".hosted-form" ? {} : null) })).toBe(true);
    expect(pausesTimedRefresh("inbox", { closest: () => null })).toBe(false);
    expect(pausesTimedRefresh("inbox", null)).toBe(false);
  });
});
