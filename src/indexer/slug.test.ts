import { describe, expect, it } from "vitest";
import {
  projectFromMemoryPath,
  projectIndexPath,
  projectNotesPath,
  projectRoot,
  projectSlug,
} from "./slug.ts";

describe("projectSlug", () => {
  it("flattens a nested project path", () => {
    expect(projectSlug("slopkit/agency")).toBe("slopkit--agency");
    expect(projectSlug("slopkit/dev-agency/test-thing")).toBe(
      "slopkit--dev-agency--test-thing",
    );
  });

  it("normalises case and stray slashes so one project has one slug", () => {
    expect(projectSlug("/SlopKit/Agency/")).toBe("slopkit--agency");
    expect(projectSlug("slopkit//agency")).toBe("slopkit--agency");
  });

  it("replaces characters that cannot appear in a file name", () => {
    expect(projectSlug("group/my project")).toBe("group--my-project");
    expect(projectSlug("group/x_y.z")).toBe("group--x_y.z");
  });

  it("refuses an empty path rather than producing a root page", () => {
    expect(() => projectSlug("   ")).toThrow(/empty project path/);
    expect(() => projectSlug("///")).toThrow(/empty project path/);
  });
});

describe("project paths", () => {
  it("puts every page under the project's own directory", () => {
    expect(projectRoot("slopkit/agency")).toBe("projects/slopkit--agency");
    expect(projectIndexPath("slopkit/agency")).toBe(
      "projects/slopkit--agency/index.md",
    );
    expect(projectNotesPath("slopkit/agency")).toBe(
      "projects/slopkit--agency/notes.md",
    );
  });
});

describe("projectFromMemoryPath", () => {
  it("reads the project a memory path belongs to", () => {
    expect(
      projectFromMemoryPath("shared/projects/slopkit--agency/decisions.md"),
    ).toEqual({ slug: "slopkit--agency", page: "decisions.md" });
    expect(projectFromMemoryPath("projects/x--y/index.md")).toEqual({
      slug: "x--y",
      page: "index.md",
    });
  });

  it("returns null for pages outside a project directory", () => {
    expect(projectFromMemoryPath("shared/index.md")).toBeNull();
    expect(projectFromMemoryPath("shared/projects/index.md")).toBeNull();
    expect(projectFromMemoryPath("roles/steward/index.md")).toBeNull();
  });
});
