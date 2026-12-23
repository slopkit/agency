import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  layerSkillMdCandidates,
  parseSkillMarkdown,
  resolveLayerSkillMd,
  siblingSkillLinksAsNames,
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

describe("siblingSkillLinksAsNames", () => {
  it("names a sibling skill instead of a path no packaged skill can open", () => {
    expect(
      siblingSkillLinksAsNames("Read [write-tech-core](../write-tech-core/SKILL.md) first."),
    ).toBe("Read the `write-tech-core` skill first.");
  });

  it("keeps link text that differs from the name", () => {
    expect(
      siblingSkillLinksAsNames("See [the base rules](../write-tech-core/SKILL.md)."),
    ).toBe("See the base rules (the `write-tech-core` skill).");
  });

  it("leaves other links alone", () => {
    const text = "[checklist](references/security-checklist.md) and [x](https://e.x/SKILL.md)";
    expect(siblingSkillLinksAsNames(text)).toBe(text);
  });
});
