import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const srcSkills = resolve("src/skills");
const mirror = resolve("layers/operator-skills/local");

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function relativeFiles(root: string): string[] {
  return filesUnder(root)
    .map((file) => relative(root, file))
    .sort();
}

const skills = readdirSync(srcSkills, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => name !== "unslop" && name !== "implementing")
  .sort();

describe("operator-skills layer", () => {
  it("mirrors every Agency-owned skill byte-for-byte", () => {
    // The layer archives as a self-contained flake, so `./local` is a copy of
    // `src/skills`, not an import. A drifted copy ships the wrong instructions
    // to the operator, and nothing else would notice.
    for (const name of skills) {
      const source = resolve(srcSkills, name);
      const copy = resolve(mirror, name);
      expect(relativeFiles(copy), `local/${name} file set drifted`).toEqual(
        relativeFiles(source),
      );
      for (const file of relativeFiles(source)) {
        expect(
          readFileSync(resolve(copy, file)).equals(
            readFileSync(resolve(source, file)),
          ),
          `local/${name}/${file} differs from src/skills/${name}/${file}`,
        ).toBe(true);
      }
    }
  });

  it("mounts the local mirror and the write-tech docs skills", () => {
    const layer = readFileSync("layers/operator-skills/default.nix", "utf8");
    expect(layer).toContain("./local");
    expect(layer).toContain("write-tech-changelog");
  });

  it("keeps the same pinned rev as the writing layer", () => {
    expect(readFileSync("layers/operator-skills/skills.nix", "utf8")).toBe(
      readFileSync("layers/writing/skills.nix", "utf8"),
    );
  });

  it("is composed by the operator with its toolkit layers", () => {
    const module = readFileSync("agents/agency-operator/default.nix", "utf8");
    for (const layer of [
      "operator-skills",
      "brave-search",
      "protector",
      "agent-browser",
      "superpowers",
      "osmani-browser",
      "osmani-security",
      "impeccable",
      "mattpocock-research",
    ]) {
      expect(module, `agency-operator does not compose layers.${layer}`).toContain(
        `layers.${layer}`,
      );
    }
  });
});
