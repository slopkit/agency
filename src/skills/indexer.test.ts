import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { indexerDailyBriefing } from "../runtime/daily-briefings.ts";

const ROOT = resolve(".");
const CATALOG = "src/indexer/verify.ts";
const SKILL = "src/skills/indexer/SKILL.md";
const MIRROR = "layers/operator-skills/local/indexer/SKILL.md";
const ALLOWED = new Set([CATALOG, SKILL, MIRROR]);

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

function scannedFiles(): string[] {
  const dirs = ["src", "docs", "relay", "layers", "scripts", "templates"];
  const files = dirs.flatMap((dir) => {
    try {
      return filesUnder(join(ROOT, dir));
    } catch {
      return [];
    }
  });
  return files
    .map((file) => relative(ROOT, file).split("\\").join("/"))
    .filter((file) =>
      /\.(ts|md|ya?ml|nix)$/.test(file) && !file.endsWith(".test.ts")
    );
}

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

/**
 * The five operation names have one prose home (the skill, and its
 * operator-skills mirror) and one code home (the catalog). A restatement in the
 * brief, the docs or a comment would drift on the next reword.
 */
const OPERATION_NAME =
  /\bpath-exists\b|\bpath-gone\b|\bpipeline-green\b|\bscript\s+<|\bgrep\s+</;

describe("the indexer skill's grammar has one prose home", () => {
  it("keeps operation names out of the brief, docs and code except the catalog and skill", () => {
    const leaks = scannedFiles().flatMap((file) => {
      if (ALLOWED.has(file)) return [];
      const text = readFileSync(join(ROOT, file), "utf8");
      return OPERATION_NAME.test(text) ? [file] : [];
    });
    expect(leaks).toEqual([]);
  });

  it("points the daily brief at the skill and names the checked write tool", () => {
    const brief = indexerDailyBriefing();
    expect(brief).toContain("`indexer` skill");
    expect(brief).toContain("`memory_write`");
    expect(brief).toContain("`mcp__memory__write`");
    expect(brief).not.toContain("path-exists");
    expect(brief).not.toContain("pipeline-green");
  });

  it("keeps the reader's reference in the skill, names the write tool, and stops crediting the map job", () => {
    const skill = readFileSync(SKILL, "utf8");
    for (const op of [
      "path-exists <glob>",
      "path-gone <glob>",
      "grep <glob> <pattern>",
      "script <name>",
      "pipeline-green",
    ]) {
      expect(skill).toContain(op);
    }
    expect(skill).toContain("memory_write");
    expect(skill).toContain("mcp__memory__write");
    expect(skill).not.toContain("map job can actually run");
  });

  it("keeps the operator-skills mirror byte-identical", () => {
    expect(readFileSync(MIRROR).equals(readFileSync(SKILL))).toBe(true);
  });
});
