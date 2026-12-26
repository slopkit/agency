import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("indexer skill", () => {
  const skill = readFileSync("src/skills/indexer/SKILL.md", "utf8");
  const flat = skill.replace(/\s+/g, " ");

  it("says the map run writes the registry table and the session never edits it", () => {
    expect(flat).toContain(
      "The map run writes your project's row from `index.md`; never edit the table.",
    );
    expect(flat).toContain(
      "The row is a discovery aid and the page is the source",
    );
    expect(skill).not.toContain("Update your project's row");
  });

  it("lists the registry row among the map job's pre-written output", () => {
    expect(flat).toContain("your project's row in `shared/projects/index.md`");
    expect(flat).toContain("Read them; never edit them");
  });
});
