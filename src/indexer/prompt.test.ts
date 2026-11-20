import { describe, expect, it } from "vitest";
import { projectKnowledgeBlock } from "./prompt.ts";

describe("projectKnowledgeBlock", () => {
  it("names the project's own page and when to read it", () => {
    const block = projectKnowledgeBlock("slopkit/agency");
    expect(block).toContain("shared/projects/slopkit--agency/index.md");
    expect(block).toContain("before planning or changing code");
    expect(block).toContain("memory_project_list");
  });

  it("is empty for a session with no project", () => {
    expect(projectKnowledgeBlock("")).toBe("");
    expect(projectKnowledgeBlock("   ")).toBe("");
  });

  it("names the registry for a role that spans projects", () => {
    const steward = projectKnowledgeBlock("slopkit/agency", "steward");
    expect(steward).toContain("memory_project_list");
    expect(steward).not.toContain("projects/slopkit--agency");
    expect(projectKnowledgeBlock("slopkit/agency", "operator")).not.toContain(
      "projects/slopkit--agency",
    );
  });
});
