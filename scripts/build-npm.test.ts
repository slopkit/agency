import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildNpm, compileModule, isShipped, publishedExports, publishedManifest, rewriteSpecifiers } from "./build-npm.ts";

describe("rewriteSpecifiers", () => {
  it("points relative .ts imports, exports and dynamic imports at .js", () => {
    const code = [
      'import { a } from "./a.ts";',
      "import type { B } from '../b.ts';",
      'export * from "./c.ts";',
      'import "./side.ts";',
      'const d = await import("./d.ts");',
    ].join("\n");
    expect(rewriteSpecifiers(code)).toBe([
      'import { a } from "./a.js";',
      "import type { B } from '../b.js';",
      'export * from "./c.js";',
      'import "./side.js";',
      'const d = await import("./d.js");',
    ].join("\n"));
  });

  it("leaves package specifiers, skills and other files alone", () => {
    const code = [
      'import { step } from "@slopkit/agency/tools/step.ts";',
      'import skill from "../skills/testing/SKILL.md";',
      'const path = "./notes.ts.txt";',
    ].join("\n");
    expect(rewriteSpecifiers(code)).toBe(code);
  });
});

describe("compileModule", () => {
  it("erases types and keeps the code", () => {
    const js = compileModule('import type { X } from "./x.ts";\nexport const n: number = 1;\n');
    expect(js).not.toContain("number");
    expect(js).not.toContain("./x.ts");
    expect(js).toContain("export const n");
  });
});

describe("the published manifest", () => {
  const exports = {
    ".": "./src/index.ts",
    "./tools/step.ts": "./src/tools/step.ts",
    "./skills/*": "./src/skills/*/SKILL.md",
    "./package.json": "./package.json",
  };

  it("maps each module to its JavaScript and its source types", () => {
    expect(publishedExports(exports)).toEqual({
      ".": { types: "./src/index.ts", default: "./src/index.js" },
      "./tools/step.ts": { types: "./src/tools/step.ts", default: "./src/tools/step.js" },
      "./skills/*": "./src/skills/*/SKILL.md",
      "./package.json": "./package.json",
    });
  });

  it("drops dev tooling and publishes to npmjs.org", () => {
    const manifest = publishedManifest({
      name: "@slopkit/agency",
      version: "1.2.3",
      exports,
      scripts: { test: "vitest run" },
      devDependencies: { vitest: "^3.0.0" },
      dependencies: { pg: "^8" },
    });
    expect(manifest.scripts).toBeUndefined();
    expect(manifest.devDependencies).toBeUndefined();
    expect(manifest.dependencies).toEqual({ pg: "^8" });
    expect(manifest.publishConfig).toEqual({ access: "public", registry: "https://registry.npmjs.org/" });
  });
});

describe("isShipped", () => {
  it("keeps tests and fixtures out", () => {
    expect(isShipped("src/tools/step.ts")).toBe(true);
    expect(isShipped("src/tools/step.test.ts")).toBe(false);
    expect(isShipped("src/forge/fixtures/push.json")).toBe(false);
    expect(isShipped("src/skills/testing/SKILL.md")).toBe(true);
  });
});

describe("buildNpm", () => {
  const out = mkdtempSync(join(tmpdir(), "agency-npm-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("stages every exported module as JavaScript next to its source", () => {
    buildNpm(process.cwd(), out);
    const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8")) as {
      exports: Record<string, string | { types: string; default: string }>;
    };
    for (const [key, target] of Object.entries(pkg.exports)) {
      if (typeof target === "string" || key.includes("*")) continue;
      expect(existsSync(join(out, target.default)), target.default).toBe(true);
      expect(existsSync(join(out, target.types)), target.types).toBe(true);
    }
    expect(existsSync(join(out, "src/cli/sync-pull.ts"))).toBe(true);
    expect(existsSync(join(out, "src/tools/step.test.ts"))).toBe(false);
    expect(existsSync(join(out, "src/tools/step.test.js"))).toBe(false);
  });
});
