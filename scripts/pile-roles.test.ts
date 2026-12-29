import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHARED_DIR, sharedSkills } from "./sync-pile-skills.ts";

const layer = "layers/pile-roles";
const template = readFileSync("templates/pile/workflows/agency.toml", "utf8");

function filesUnder(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(dir, join(rel, entry.name)) : [join(rel, entry.name)],
  );
}

/** Every text a Pile session reads that Agency writes. */
const texts = ["AGENTS.md", ...filesUnder(layer).filter((f) => f.endsWith(".md") && f !== "AGENTS.md")];

describe("pile-roles layer", () => {
  it("has Agency's own skills as `node scripts/sync-pile-skills.ts` writes them", () => {
    const wanted = sharedSkills();
    expect(filesUnder(SHARED_DIR).sort()).toEqual([...wanted.keys()].sort());
    for (const [file, text] of wanted) {
      expect(readFileSync(join(SHARED_DIR, file), "utf8"), file).toBe(text);
    }
  });

  it("names nothing of GitLab's lane to an agent in Pile", () => {
    for (const file of texts) {
      const text = readFileSync(join(layer, file), "utf8");
      expect(text, file).not.toMatch(/\b(mr_[a-z]+|glab|MRs?|GitLab|status::|kit::|git_push_branch|memory_[a-z]+)\b/);
    }
  });

  it("has every skill its texts send an agent to", () => {
    const nix = ["writing", "review-writing", "fetched-skills"]
      .map((name) => readFileSync(`layers/${name}/default.nix`, "utf8"))
      .join("\n");
    const here = [...readdirSync(`${layer}/skills`), ...readdirSync(SHARED_DIR)];
    const own = texts.filter((f) => !f.startsWith("shared/"));
    for (const name of [
      "write-tech-task-plan",
      "write-tech-commit-message",
      "security-and-hardening",
      "impeccable",
      "browser-testing-with-devtools",
    ]) {
      expect(nix, name).toContain(`"${name}"`);
    }
    for (const file of own) {
      const text = readFileSync(join(layer, file), "utf8");
      for (const [, name] of text.matchAll(/`((?:stage|quality|code|receiving|diagnosing|domain|review|verification)-[a-z-]+)`/g)) {
        expect(here, `${file} sends to ${name}`).toContain(name);
      }
    }
  });

  it("gives every Stage of the template a skill that exists, and an agent the installer makes", () => {
    const install = readFileSync("scripts/pile-install.sh", "utf8");
    const roles = /for role in ([a-z ]+);/.exec(install)![1]!.split(" ");
    const stages = template.split("[[stage]]").slice(1);
    expect(stages).toHaveLength(7);
    for (const stage of stages) {
      const skill = /`(stage-[a-z]+)`/.exec(stage)![1]!;
      expect(existsSync(`${layer}/skills/${skill}/SKILL.md`), skill).toBe(true);
      expect(roles).toContain(/owner = "agent:([a-z]+)"/.exec(stage)![1]);
    }
  });

  it("keeps the image free of GitLab, Flue and their tokens", () => {
    const image = readFileSync("agents/agency-pile/default.nix", "utf8");
    expect(image).not.toMatch(/layers\.(agency|flue|gitlab|operator-kit|memory|persona-documenter)\b/);
  });
});
