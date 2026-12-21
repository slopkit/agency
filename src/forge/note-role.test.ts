import { describe, expect, it } from "vitest";
import { decidePreflight, lastSuccessfulAgentNote } from "../agent-ci/preflight.ts";
import { attachSessionFooter } from "../tools/core/gitlab-actions.ts";
import { envForgeConnection } from "../tenants/env-tenant.ts";
import { noteRoleOf, preflightIdentities } from "../tenants/identities.ts";
import type { ForgeConnection } from "../tenants/types.ts";
import { markedRole, roleMarker, withRoleMarker } from "./note-role.ts";

const single: ForgeConnection = {
  id: "acme-gl",
  tenantId: "acme",
  forge: "gitlab",
  apiUrl: "https://gitlab.acme.test/api/v4",
  webUrl: "https://gitlab.acme.test",
  identityMode: "single",
  shared: { username: "project_9_bot_agency", tokenRef: "bao://a#t" },
};

describe("role marker", () => {
  it("is appended once and read back", () => {
    const body = withRoleMarker("Looks good.", "reviewer");
    expect(body).toBe(`Looks good.\n\n${roleMarker("reviewer")}`);
    expect(withRoleMarker(body, "planner")).toBe(body);
    expect(markedRole(body)).toBe("reviewer");
    expect(markedRole("no marker")).toBeNull();
  });

  it("is on every agent note, with a visible role header only in single mode", () => {
    const base = { role: "reviewer" as const, projectId: "42", mrIid: 3 };
    const plain = attachSessionFooter("Done.", base);
    expect(plain.startsWith("Done.")).toBe(true);
    expect(markedRole(plain)).toBe("reviewer");
    const shared = attachSessionFooter("Done.", { ...base, identityMode: "single" });
    expect(shared.startsWith("**reviewer** · Done.")).toBe(true);
    expect(attachSessionFooter(shared, { ...base, identityMode: "single" })).toBe(shared);
    expect(markedRole(attachSessionFooter("x", { ...base, projectId: "" }))).toBe("reviewer");
  });
});

describe("noteRoleOf", () => {
  it("trusts the marker only on our own accounts", () => {
    const body = withRoleMarker("hi", "planner");
    expect(noteRoleOf(single, { author: "project_9_bot_agency", body })).toBe("planner");
    expect(noteRoleOf(single, { author: "mallory", body })).toBeNull();
    expect(noteRoleOf(single, { author: "project_9_bot_agency", body: "unmarked" })).toBeNull();
  });

  it("falls back to the account's role", () => {
    const env = envForgeConnection({});
    expect(noteRoleOf(env, { author: "bot-tester", body: "old note" })).toBe("tester");
    expect(noteRoleOf(env, { author: "bot-tester", body: withRoleMarker("x", "reviewer") })).toBe("reviewer");
  });
});

describe("preflight in single mode", () => {
  const note = (id: number, author: string, body: string, createdAt: string) => ({
    id, author, body, createdAt, system: false,
  });
  const notes = [
    note(1, "project_9_bot_agency", withRoleMarker("planned", "planner"), "2026-12-01T10:00:00Z"),
    note(2, "project_9_bot_agency", withRoleMarker("reviewed", "reviewer"), "2026-12-01T11:00:00Z"),
  ];

  it("finds each role's own last note by its marker", () => {
    const identities = preflightIdentities(single);
    expect(lastSuccessfulAgentNote(notes, "planner", identities)?.id).toBe(1);
    expect(lastSuccessfulAgentNote(notes, "reviewer", identities)?.id).toBe(2);
    // The default rules trust the marker on a machine account too.
    expect(lastSuccessfulAgentNote(notes, "planner")?.id).toBe(1);
    expect(lastSuccessfulAgentNote([{ ...notes[0]!, author: "alice" }], "planner")).toBeNull();
  });

  it("skips a re-wake with nothing new, and the shared account's note is not a human's", () => {
    const decision = decidePreflight({
      role: "reviewer",
      labelEvents: [],
      mr: { iid: 3, title: "t", description: "", labels: [], state: "opened" } as never,
      notes,
      commits: [],
      baseMessage: "go",
      identities: preflightIdentities(single),
    });
    expect(decision.skip).toBe(true);
  });
});
