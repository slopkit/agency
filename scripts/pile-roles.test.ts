import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHARED_DIR, sharedSkills } from "./sync-pile-skills.ts";

const layer = "layers/pile-roles";
const stagesDir = "layers/pile-stages/skills";
const ROLES = ["planner", "developer", "reviewer", "tester", "documenter"];
const template = readFileSync("templates/pile/agency.ts", "utf8");
/** Each agent's step of the template: whose it is, and the skill it names. */
const stages = [...template.matchAll(/agent\(who\.([a-z]+), \{[^}]*?`(stage-[a-z]+)`/g)].map(([, owner, skill]) => ({ owner: owner!, skill: skill! }));

function filesUnder(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(dir, join(rel, entry.name)) : [join(rel, entry.name)],
  );
}

/** Every text a Pile session reads that Agency writes. */
const texts = [layer, stagesDir].flatMap((dir) =>
  filesUnder(dir).filter((f) => f.endsWith(".md")).map((f) => join(dir, f)),
);
/** What an image composes itself. */
const composed = (role: string) =>
  [...readFileSync(`agents/agency-pile-${role}/default.nix`, "utf8").matchAll(/layers\.([a-z-]+)/g)].map(([, name]) => name!);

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
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/\b(mr_[a-z]+|glab|MRs?|GitLab|status::|kit::|git_push_branch|memory_[a-z]+)\b/);
    }
  });

  it("lets nobody wait for a Check, and sends them to the report before the output", () => {
    const rules = readFileSync(`${layer}/AGENTS.md`, "utf8");
    expect(rules.indexOf("`failure_report` first")).toBeGreaterThan(0);
    expect(rules.indexOf("`failure_report` first")).toBeLessThan(rules.indexOf("`check_log`"));
    expect(rules).toMatch(/Do not wait for Checks/);
    for (const file of readdirSync(stagesDir)) {
      expect(readFileSync(join(stagesDir, file, "SKILL.md"), "utf8"), file).not.toMatch(/`check_log`|\bwait for the Checks\b|`to`/);
    }
  });

  it("has every skill its texts send an agent to", () => {
    const nix = ["writing", "review-writing", "fetched-skills"]
      .map((name) => readFileSync(`layers/${name}/default.nix`, "utf8"))
      .join("\n");
    const here = [...readdirSync(stagesDir), ...readdirSync(SHARED_DIR)];
    const own = texts.filter((f) => !f.startsWith(SHARED_DIR));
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
      const text = readFileSync(file, "utf8");
      for (const [, name] of text.matchAll(/`((?:stage|quality|code|receiving|diagnosing|domain|review|verification)-[a-z-]+)`/g)) {
        expect(here, `${file} sends to ${name}`).toContain(name);
      }
    }
  });

  it("gives every Stage of the template a skill that exists, and an agent the installer makes", () => {
    const install = readFileSync("scripts/pile-install.sh", "utf8");
    const roles = /for role in ([a-z ]+);/.exec(install)![1]!.split(" ");
    expect(stages).toHaveLength(6);
    for (const { owner, skill } of stages) {
      expect(existsSync(`${stagesDir}/${skill}/SKILL.md`), skill).toBe(true);
      expect(roles).toContain(owner);
    }
    // The names that the file gives to its agents are those that exist.
    expect([.../= agents\(([^)]+)\)/.exec(template)![1]!.matchAll(/"([a-z]+)"/g)].map(([, name]) => name)).toEqual(roles);
  });

  it("gives each role's image the skills of the Stages it owns, and of no other", () => {
    const wanted = new Map(ROLES.map((role) => [role, new Set<string>()]));
    for (const { owner, skill } of stages) wanted.get(owner)!.add(`pile-${skill}`);
    for (const role of ROLES) {
      expect(composed(role).filter((l) => l.startsWith("pile-stage-")).sort(), role).toEqual([...wanted.get(role)!].sort());
    }
  });

  it("gives each role's image what its Stages' skills call for", () => {
    const from: Record<string, readonly string[]> = {
      "write-tech-task-plan": ["writing"],
      "write-tech-commit-message": ["review-writing"],
      "security-and-hardening": ["osmani-security"],
      "impeccable": ["impeccable"],
      "browser-testing-with-devtools": ["osmani-browser"],
      "agent-browser": ["agent-browser", "hunt"],
      "hunt": ["hunt"],
    };
    for (const role of ROLES) {
      const layers = composed(role);
      for (const stage of layers.filter((l) => l.startsWith("pile-stage-"))) {
        const text = readFileSync(`${stagesDir}/${stage.replace("pile-", "")}/SKILL.md`, "utf8");
        for (const [skill, providers] of Object.entries(from)) {
          if (!text.includes(`\`${skill}`)) continue;
          expect(providers.some((p) => layers.includes(p)), `${role} needs ${skill}`).toBe(true);
        }
      }
    }
  });

  it("keeps the images free of GitLab, Flue and their tokens", () => {
    for (const file of ["agents/pile-role.nix", ...ROLES.map((role) => `agents/agency-pile-${role}/default.nix`)]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /layers\.(agency|flue|gitlab|operator-kit|memory|persona-documenter)\b/,
      );
    }
  });
});
