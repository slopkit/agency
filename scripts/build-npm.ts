// Stage the npm tarball of @slopkit/agency in dist/npm.
//
// The repo runs its TypeScript directly (Node strips the types), but Node
// refuses to strip types under node_modules, so an installed package must
// ship JavaScript. Each module gets a `.js` file next to its `.ts` source,
// with relative `.ts` specifiers rewritten to `.js`, and every export points
// at the JavaScript (`default`) and the source (`types`). The sources stay in
// the tarball: they are the types, Flue's bundler reads them, and the CI
// template copies the package out of node_modules and runs `src/cli/*.ts`.
//
// Usage: node scripts/build-npm.ts [outDir]
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";

/** Files and folders copied from the repo root into the tarball. */
export const PACKAGE_FILES = ["src", "db.ts", "flue.config.ts", "README.md", "LICENSE", "CHANGELOG.md"];

/** Test files and test-only folders stay out of the tarball. */
export function isShipped(path: string): boolean {
  if (path.endsWith(".test.ts")) return false;
  return !path.split("/").some((part) => part === "__fixtures__" || part === "fixtures" || part === "testdata");
}

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]*?)\.ts\2/g;

/** Rewrites relative `.ts` import and export specifiers to `.js`. */
export function rewriteSpecifiers(code: string): string {
  return code.replace(SPECIFIER, (_match, lead: string, quote: string, path: string) => `${lead}${quote}${path}.js${quote}`);
}

/** Compiles one module: erase the types, then point relative imports at `.js`. */
export function compileModule(source: string): string {
  return rewriteSpecifiers(stripTypeScriptTypes(source, { mode: "strip" }));
}

type ExportTarget = string | { types: string; default: string };

/** The published `exports`: each `.ts` target becomes `{ types, default }`. */
export function publishedExports(exports: Record<string, string>): Record<string, ExportTarget> {
  const out: Record<string, ExportTarget> = {};
  for (const [key, target] of Object.entries(exports)) {
    out[key] = target.endsWith(".ts") && !target.endsWith(".d.ts")
      ? { types: target, default: target.replace(/\.ts$/, ".js") }
      : target;
  }
  return out;
}

type PackageJson = Record<string, unknown> & { exports: Record<string, string> };

/** The published package.json: no dev tooling, JavaScript exports, npmjs.org. */
export function publishedManifest(pkg: PackageJson): Record<string, unknown> {
  const { scripts: _scripts, devDependencies: _dev, private: _private, ...rest } = pkg;
  return {
    ...rest,
    exports: publishedExports(pkg.exports),
    publishConfig: { access: "public", registry: "https://registry.npmjs.org/" },
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

export function buildNpm(root: string, outDir: string): string[] {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  for (const entry of PACKAGE_FILES) {
    const from = join(root, entry);
    const files = statSync(from).isDirectory() ? walk(from) : [from];
    for (const file of files) {
      const rel = relative(root, file);
      if (!isShipped(rel)) continue;
      const to = join(outDir, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(file, to);
      written.push(rel);
      if (rel.endsWith(".ts") && !rel.endsWith(".d.ts")) {
        const js = rel.replace(/\.ts$/, ".js");
        writeFileSync(join(outDir, js), compileModule(readFileSync(file, "utf8")));
        written.push(js);
      }
    }
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as PackageJson;
  writeFileSync(join(outDir, "package.json"), `${JSON.stringify(publishedManifest(pkg), null, 2)}\n`);
  written.push("package.json");
  return written;
}

if (import.meta.main) {
  const root = join(dirname(new URL(import.meta.url).pathname), "..");
  const outDir = process.argv[2] ?? join(root, "dist", "npm");
  const written = buildNpm(root, outDir);
  console.log(`build-npm: ${written.length} files in ${outDir}`);
}
