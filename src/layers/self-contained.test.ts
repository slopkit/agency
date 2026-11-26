import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const layersDir = resolve("layers");

/** `import ./x` / `import ../x` targets, ignoring comments. */
function imports(body: string): string[] {
  const code = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/#[^\n]*/g, "");
  return [...code.matchAll(/\bimport\s+(\.{1,2}\/[^\s;)]+)/g)].map(
    (match) => match[1].replace(/^"|"$/g, ""),
  );
}

function importedFileOutside(
  layerDir: string,
  file: string,
  seen = new Set<string>(),
): string | null {
  if (seen.has(file) || !existsSync(file)) return null;
  seen.add(file);
  for (const raw of imports(readFileSync(file, "utf8"))) {
    const target = resolve(dirname(file), raw);
    if (!target.startsWith(layerDir + sep)) return target;
    if (existsSync(target) && statSync(target).isFile()) {
      const nested = importedFileOutside(layerDir, target, seen);
      if (nested) return nested;
    }
  }
  return null;
}

describe("layer flake archives", () => {
  const layers = readdirSync(layersDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(resolve(layersDir, name, "flake.nix")));

  it("gives every layer directory a flake to publish", () => {
    // `rig publish` resolves a layer's source from `layers/<name>/flake.nix`.
    // Without one the layer cannot be published by name at all: the CLI's
    // eval-export fallback refuses a layer that carries packages, so the
    // publish ends in "source directory is missing" — and every agent that
    // composes the layer fails with it.
    const dirs = readdirSync(layersDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(dirs.length).toBeGreaterThan(0);
    for (const name of dirs) {
      expect(existsSync(resolve(layersDir, name, "flake.nix")), name).toBe(true);
    }
  });

  it("imports only files inside the layer", () => {
    // `rig publish` archives `layers/<name>` as a self-contained flake. An
    // import of a sibling such as `../slopkit-skills` is missing from that
    // archive, so publish rejects it before the image is built.
    for (const name of layers) {
      const layerDir = resolve(layersDir, name);
      const outside = importedFileOutside(
        layerDir,
        resolve(layerDir, "flake.nix"),
      );
      expect(
        outside,
        `layers/${name} imports ${outside} outside its archive`,
      ).toBeNull();
    }
  });

  it("keeps each copy inside the layer that mounts it", () => {
    for (const name of ["writing", "persona-documenter", "quickpage"]) {
      expect(existsSync(resolve(layersDir, name, "skills.nix"))).toBe(true);
    }
  });
});
