import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { renderAdmin, renderPending, renderSettings } from "./hosted-views.js";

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
});
