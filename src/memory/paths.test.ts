import { describe, expect, it } from "vitest";
import { resolveMemoryPath, scopeRoot } from "./paths.ts";

describe("scopeRoot", () => {
  it("maps shared and role", () => {
    expect(scopeRoot("shared", "developer")).toBe("shared");
    expect(scopeRoot("role", "developer")).toBe("roles/developer");
  });
});

describe("resolveMemoryPath", () => {
  it("defaults to index.md under scope", () => {
    expect(resolveMemoryPath({ scope: "shared", role: "developer" })).toBe(
      "shared/index.md",
    );
    expect(resolveMemoryPath({ scope: "role", role: "tester" })).toBe(
      "roles/tester/index.md",
    );
  });

  it("joins relative page paths", () => {
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "planner",
        path: "notes/foo.md",
      }),
    ).toBe("roles/planner/notes/foo.md");
  });

  it("accepts the repo-rooted form memoryList returns", () => {
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "planner",
        path: "roles/planner/notes/foo.md",
      }),
    ).toBe("roles/planner/notes/foo.md");
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "planner",
        path: "notes/foo.md",
      }),
    ).toBe("roles/planner/notes/foo.md");
    expect(
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "shared/index.md",
      }),
    ).toBe("shared/index.md");
  });

  it("maps the bare scope root to index.md", () => {
    expect(
      resolveMemoryPath({ scope: "shared", role: "developer", path: "shared" }),
    ).toBe("shared/index.md");
    expect(
      resolveMemoryPath({ scope: "role", role: "developer", path: "roles/developer" }),
    ).toBe("roles/developer/index.md");
  });

  it("does not strip a path that merely shares a prefix with the root", () => {
    expect(
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "special/foo.md",
      }),
    ).toBe("shared/special/foo.md");
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "roles/developer-notes/x.md",
      }),
    ).toBe("roles/developer/roles/developer-notes/x.md");
  });

  it("does not strip another scope's root (it stays inside scope)", () => {
    // `roles/shared/x.md` is not `shared/...`, so it is a relative name inside
    // `shared`; the join cannot escape, and it must not be rejected.
    expect(
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "roles/shared/x.md",
      }),
    ).toBe("shared/roles/shared/x.md");
  });

  it("rejects absolute, parent, and escaping paths", () => {
    expect(() =>
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "/etc/passwd",
      })
    ).toThrow(/absolute|escape|invalid/i);
    expect(() =>
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "../x.md",
      })
    ).toThrow(/escape|invalid/i);
    expect(() =>
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "../../shared/secret.md",
      })
    ).toThrow(/escape|invalid/i);
  });
});
