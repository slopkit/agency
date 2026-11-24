import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { extractFiles, listSourceFiles, regexSymbols } from "./extract.ts";
import type { ProcessResult } from "../util/process.ts";

function res(partial: Partial<ProcessResult> = {}): ProcessResult {
  return { code: 0, stdout: "", stderr: "", ...partial };
}

async function fixture(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "indexer-extract-"));
  for (const [path, content] of Object.entries(files)) {
    const abs = join(dir, path);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content);
  }
  return dir;
}

describe("regexSymbols", () => {
  it("finds TypeScript declarations with their lines", () => {
    const symbols = regexSymbols(
      "src/a.ts",
      [
        'import x from "./b";',
        "export interface Store {",
        "export class MemoryStore {",
        "  write() {}",
        "}",
        "export const make = () => 1;",
      ].join("\n"),
    );
    expect(symbols.map((symbol) => `${symbol.line}:${symbol.name}`)).toEqual([
      "2:Store",
      "3:MemoryStore",
      "6:make",
    ]);
  });

  it("finds Rust, Python, and Go declarations", () => {
    expect(regexSymbols("a.rs", "pub fn run() {}\nstruct Store;").map((s) => s.name)).toEqual([
      "run",
      "Store",
    ]);
    expect(regexSymbols("a.py", "class Store:\n    def write(self):").map((s) => s.name)).toEqual([
      "Store",
      "write",
    ]);
    expect(regexSymbols("a.go", "func (s *Store) Write() {}\ntype User struct{}").map((s) => s.name)).toEqual([
      "Write",
      "User",
    ]);
  });

  it("returns nothing for a file it does not scan", () => {
    expect(regexSymbols("README.md", "# Title")).toEqual([]);
  });
});

describe("listSourceFiles", () => {
  it("keeps source files, drops excluded directories and dotfiles", async () => {
    const files = await listSourceFiles("/repo", async () =>
      res({
        stdout: [
          "src/a.ts",
          "node_modules/x/index.js",
          ".hidden.ts",
          "README.md",
          "src/b.rs",
        ].join("\n"),
      })
    );
    expect(files).toEqual(["src/a.ts", "src/b.rs"]);
  });

  it("fails loudly when rg cannot list the tree", async () => {
    await expect(
      listSourceFiles("/repo", async () => res({ code: 2, stderr: "boom" })),
    ).rejects.toThrow(/rg --files failed/);
  });
});

describe("extractFiles", () => {
  it("falls back to the syntax scan when no server is available", async () => {
    const dir = await fixture({
      "src/a.ts": 'export function alpha() {}\nimport { b } from "./b";\n',
      "src/b.ts": "export const beta = 1;\n",
    });
    const result = await extractFiles({
      dir,
      paths: ["src/a.ts", "src/b.ts"],
      run: async () => res({ code: 1 }),
      forceRegex: true,
    });
    expect(result.extractor).toBe("regex");
    const a = result.files.find((file) => file.path === "src/a.ts")!;
    expect(a.symbols.map((symbol) => symbol.name)).toEqual(["alpha"]);
    expect(a.imports).toEqual(["src/b.ts"]);
  });

  it("skips a file that disappears between listing and reading", async () => {
    const dir = await fixture({ "src/a.ts": "export const a = 1;\n" });
    const result = await extractFiles({
      dir,
      paths: ["src/a.ts", "src/gone.ts"],
      forceRegex: true,
    });
    expect(result.files.map((file) => file.path)).toEqual(["src/a.ts"]);
  });
});
