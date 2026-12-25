import { defineSkill, useSkill } from "@flue/runtime";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const SKIP_FILES = new Set(["SKILL.md", "skill-ref.json"]);

function sessionRoots(): string[] {
  const roots = [process.env.HOME, "/home/agent"].filter((root): root is string =>
    Boolean(root)
  );
  return [...new Set(roots)];
}

/** Paths rig materialize installs, plus harness links. */
export function layerSkillMdCandidates(
  name: string,
  roots: readonly string[] = sessionRoots(),
): string[] {
  const rel = [
    ["skills", name, "SKILL.md"],
    [".flue", "skills", name, "SKILL.md"],
    [".agents", "skills", name, "SKILL.md"],
  ] as const;
  return roots.flatMap((root) => rel.map((parts) => join(root, ...parts)));
}

export function resolveLayerSkillMd(
  name: string,
  roots: readonly string[] = sessionRoots(),
): string | undefined {
  return layerSkillMdCandidates(name, roots).find((path) => existsSync(path));
}

export function parseSkillMarkdown(
  raw: string,
  fallbackName: string,
): { name: string; description: string; instructions: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return {
      name: fallbackName,
      description: fallbackName,
      instructions: raw,
    };
  }
  const front = match[1];
  const name = unquote(front.match(/^name:\s*(.+)$/m)?.[1] ?? fallbackName);
  const description = unquote(
    front.match(/^description:\s*(.+)$/m)?.[1] ?? fallbackName,
  );
  return { name, description, instructions: match[2] };
}

/**
 * Turn a link to a sibling skill (`[write-tech-core](../write-tech-core/SKILL.md)`)
 * into its name. A skill reaches Flue as one packaged skill, so the relative
 * path names nothing the session can open: the model sent it to
 * `read_skill_resource` and got "Packaged skill file not found" on every wake.
 * By name, it activates the skill instead.
 */
export function siblingSkillLinksAsNames(instructions: string): string {
  return instructions.replace(
    /\[([^\]]+)\]\(\.\.\/([a-z0-9][a-z0-9-]*)\/SKILL\.md\)/g,
    (_link, text: string, name: string) =>
      text === name || text === `\`${name}\``
        ? `the \`${name}\` skill`
        : `${text} (the \`${name}\` skill)`,
  );
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function loadSiblingFiles(dir: string): Record<string, string> | undefined {
  const files: Record<string, string> = {};
  const walk = (rel: string) => {
    const abs = rel ? join(dir, rel) : dir;
    for (const entry of readdirSync(abs)) {
      if (!rel && SKIP_FILES.has(entry)) continue;
      const childRel = rel ? `${rel}/${entry}` : entry;
      const childAbs = join(dir, childRel);
      if (statSync(childAbs).isDirectory()) {
        walk(childRel);
        continue;
      }
      files[childRel] = readFileSync(childAbs, "utf8");
    }
  };
  walk("");
  return Object.keys(files).length > 0 ? files : undefined;
}

/**
 * Mount a skill that `rig build` pulled into the session root.
 * Local unit imports skip when the layer is not materialized.
 */
export function useLayerSkill(name: string): void {
  const mdPath = resolveLayerSkillMd(name);
  if (!mdPath) {
    if (process.env.FLUE_AGENT_MODULE) {
      throw new Error(
        `rig-built skill '${name}' missing (expected skills/${name}/SKILL.md on the session root)`,
      );
    }
    return;
  }
  const parsed = parseSkillMarkdown(readFileSync(mdPath, "utf8"), name);
  useSkill(defineSkill({
    name: parsed.name,
    description: parsed.description,
    instructions: siblingSkillLinksAsNames(parsed.instructions),
    files: loadSiblingFiles(dirname(mdPath)),
  }));
}
