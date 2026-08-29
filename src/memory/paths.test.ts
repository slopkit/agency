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
