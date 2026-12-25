import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * A skill that tells the model to read another skill only works when the role
 * mounts that other skill too. A reviewer that mounted `write-tech-pr-comment`
 * ("Read write-tech-core first") without `write-tech-core` failed that read on
 * every wake.
 */
const ROLE_FILES = readdirSync("src/agents").filter(
  (f) =>
    f.endsWith(".ts") &&
    !f.endsWith(".test.ts") &&
    !["identities.ts", "shared.ts"].includes(f),
);

function mountedSkills(file: string): Set<string> {
  const source = readFileSync(`src/agents/${file}`, "utf8");
  const names = [
    ...source.matchAll(/useLayerSkill\("([^"]+)"\)/g),
    ...source.matchAll(/from "\.\.\/skills\/([^/]+)\/SKILL\.md"/g),
  ].map((m) => m[1]!);
  // The documenter mounts its write-tech skills from a list.
  for (const m of source.matchAll(/^\s+"(write-tech-[a-z-]+)",$/gm)) {
    names.push(m[1]!);
  }
  return new Set(names);
}

/** Skills whose body sends the model to another skill, and that skill. */
const NEEDS: Array<{ when: (name: string) => boolean; needs: string }> = [
  {
    // Every write-tech skill opens with "Read write-tech-core first".
    when: (name) => name.startsWith("write-tech-") && name !== "write-tech-core",
    needs: "write-tech-core",
  },
  {
    when: (name) => name === "mr-description" || name === "reviewing",
    needs: "write-tech-pr-description",
  },
  {
    // quality-bar hands the glossary to domain-modeling and test writing to tdd.
    when: (name) => name === "quality-bar",
    needs: "domain-modeling",
  },
  {
    when: (name) => name === "quality-bar",
    needs: "tdd",
  },
];

describe("role skill dependencies", () => {
  for (const file of ROLE_FILES) {
    it(`${file} mounts every skill its skills send the model to`, () => {
      const mounted = mountedSkills(file);
      for (const name of mounted) {
        for (const rule of NEEDS) {
          if (!rule.when(name)) continue;
          expect(
            mounted.has(rule.needs),
            `${file} mounts ${name} but not ${rule.needs}`,
          ).toBe(true);
        }
      }
    });
  }

  it("the reviewer's write-tech skills reach its image through review-writing", () => {
    const layer = readFileSync("layers/review-writing/default.nix", "utf8");
    for (const skill of [
      "write-tech-core",
      "write-tech-pr-comment",
      "write-tech-commit-message",
      "write-tech-pr-description",
    ]) {
      expect(layer).toContain(`"${skill}"`);
    }
  });

  it("agency's own skills link no sibling SKILL.md by path", () => {
    // A packaged skill cannot open `../<name>/SKILL.md`; name the skill.
    for (const dir of readdirSync("src/skills", { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const body = readFileSync(`src/skills/${dir.name}/SKILL.md`, "utf8");
      expect(body, dir.name).not.toMatch(/\]\(\.\.\/[a-z0-9-]+\/SKILL\.md\)/);
    }
  });
});
