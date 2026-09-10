import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  layerSkillMdCandidates,
  parseSkillMarkdown,
  resolveLayerSkillMd,
} from "./layer-skill.ts";

describe("parseSkillMarkdown", () => {
  it("reads name and description from frontmatter", () => {
    const parsed = parseSkillMarkdown(
      "---\nname: executing-plans\ndescription: Use when a plan is ready\n---\n\n# Body\n",
      "fallback",
    );
    expect(parsed.name).toBe("executing-plans");
    expect(parsed.description).toBe("Use when a plan is ready");
    expect(parsed.instructions).toContain("# Body");
  });

  it("strips quoted descriptions", () => {
    const parsed = parseSkillMarkdown(
      '---\nname: implement\ndescription: "Quoted line"\n---\ntext\n',
      "fallback",
    );
    expect(parsed.description).toBe("Quoted line");
  });

  it("falls back when there is no frontmatter", () => {
    const parsed = parseSkillMarkdown("# Just a heading\n", "plain");
    expect(parsed.name).toBe("plain");
    expect(parsed.instructions).toContain("Just a heading");
  });
});

describe("resolveLayerSkillMd", () => {
  it("prefers skills/<name>/SKILL.md under the session root", () => {
    const root = join(
      tmpdir(),
      `agency-layer-skill-${process.pid}-${Date.now()}`,
    );
    mkdirSync(join(root, "skills", "executing-plans"), { recursive: true });
    const md = join(root, "skills", "executing-plans", "SKILL.md");
    writeFileSync(md, "---\nname: executing-plans\n---\n");
    expect(resolveLayerSkillMd("executing-plans", [root])).toBe(md);
    expect(layerSkillMdCandidates("executing-plans", [root])[0]).toBe(md);
  });

  it("returns undefined when the layer was not materialized", () => {
    expect(resolveLayerSkillMd("missing-skill", ["/no/such/session"])).toBeUndefined();
  });
});
