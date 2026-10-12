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
  });

  it("reads a shared path under either scope", () => {
    // A `scope: "both"` memory_search returns shared/... and roles/<role>/...
    // hits together, and memory_read takes one scope. Shared is readable from
    // both scopes, so a carried `shared/` root wins over the requested one.
    for (const scope of ["role", "shared"] as const) {
      expect(
        resolveMemoryPath({
          scope,
          role: "developer",
          path: "shared/notes.md",
        }),
      ).toBe("shared/notes.md");
      expect(
        resolveMemoryPath({
          scope,
          role: "developer",
          path: "shared",
        }),
      ).toBe("shared/index.md");
    }
  });

  it("rejects another role's directory", () => {
    // Role directories are private ("roles/<running-role>/ only"). Letting a
    // carried root through unchecked would grant cross-role read *and write*,
    // so a foreign role root is an escape, not a hint.
    for (const scope of ["role", "shared"] as const) {
      expect(() =>
        resolveMemoryPath({
          scope,
          role: "developer",
          path: "roles/guardian/daily/2026-10-12.md",
        })
      ).toThrow(/escape/i);
      expect(() =>
        resolveMemoryPath({
          scope,
          role: "developer",
          path: "roles/steward/index.md",
        })
      ).toThrow(/escape/i);
    }
    // Under `shared` even the caller's own role directory is unreachable:
    // memory_list / memory_search never emit a roles/ path for that scope.
    expect(() =>
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "roles/developer/notes.md",
      })
    ).toThrow(/escape/i);
    // Same-scope cross-role under `role`: the caller may reach only its own.
    expect(() =>
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "roles/documenter/docs-inventory.md",
      })
    ).toThrow(/escape/i);
  });

  it("does not strip a root that is not a known scope", () => {
    // `roles/shared` is not `shared` and not a real role, so this is a relative
    // name inside the requested scope; `roles/developer-notes` likewise.
    expect(
      resolveMemoryPath({
        scope: "shared",
        role: "developer",
        path: "roles/shared/x.md",
      }),
    ).toBe("shared/roles/shared/x.md");
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "roles/developer-notes/x.md",
      }),
    ).toBe("roles/developer/roles/developer-notes/x.md");
  });

  it("normalizes dot segments", () => {
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "./index.md",
      }),
    ).toBe("roles/developer/index.md");
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "shared/./notes.md",
      }),
    ).toBe("shared/notes.md");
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
