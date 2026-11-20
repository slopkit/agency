import { describe, expect, it } from "vitest";
import type { MapFile } from "./map.ts";
import {
  buildMapPages,
  moduleFor,
  moduleSlug,
  renderGlobalMap,
  selectModules,
} from "./map.ts";
import { extractImports, languageOf } from "./imports.ts";
import { formatSymbol, normaliseSymbols } from "./symbols.ts";

function file(path: string, symbols: number, imports: string[] = []): MapFile {
  return {
    path,
    imports,
    symbols: Array.from({ length: symbols }, (_, i) => ({
      name: `sym${i}`,
      kind: "function",
      line: i + 1,
      endLine: i + 1,
    })),
  };
}

const base = {
  extractor: "lsp" as const,
  commit: "abc123",
  generated: "2026-11-20",
};

describe("selectModules", () => {
  it("selects directories with enough files, biggest first", () => {
    const modules = selectModules([
      ...Array.from({ length: 5 }, (_, i) => file(`src/a/f${i}.ts`, 4)),
      ...Array.from({ length: 5 }, (_, i) => file(`src/b/f${i}.ts`, 1)),
      file("scripts/x.ts", 9),
    ]);
    // `""` is the group that holds every file in a directory that was not
    // selected, so the global page still accounts for them.
    expect(modules.map((m) => m.dir)).toEqual(["src/a", "", "src/b"]);
  });

  it("folds a nested directory into its nearest selected ancestor", () => {
    const files = [
      ...Array.from({ length: 5 }, (_, i) => file(`src/a/f${i}.ts`, 2)),
      file("src/a/deep/x.ts", 1),
    ];
    const modules = selectModules(files);
    expect(modules).toHaveLength(1);
    expect(moduleFor("src/a/deep/x.ts", modules)).toBe("src/a");
    expect(modules[0]?.files).toBe(6);
  });

  it("counts the files outside a module that import into it", () => {
    const modules = selectModules([
      ...Array.from({ length: 5 }, (_, i) => file(`src/a/f${i}.ts`, 2)),
      file("src/main.ts", 1, ["src/a/f1.ts"]),
      file("src/other.ts", 1, ["src/a/f2.ts"]),
    ]);
    expect(modules[0]?.importedBy).toBe(2);
  });
});

describe("moduleSlug", () => {
  it("names a page from the directory", () => {
    expect(moduleSlug("src/indexer")).toBe("src-indexer");
    expect(moduleSlug("")).toBe("root");
  });
});

describe("renderGlobalMap", () => {
  const files = [
    ...Array.from({ length: 5 }, (_, i) => file(`src/a/f${i}.ts`, 3, ["src/b/f0.ts"])),
    ...Array.from({ length: 5 }, (_, i) => file(`src/b/f${i}.ts`, 2)),
    file("src/main.ts", 2, ["src/a/f0.ts"]),
  ];

  it("links each module page and stays inside the line cap", () => {
    const modules = selectModules(files);
    const page = renderGlobalMap({ ...base, files, globalLineCap: 40 }, modules);
    expect(page).toContain("[`src/a/`](src-a.md)");
    expect(page.split("\n").length).toBeLessThanOrEqual(45);
    expect(page).toContain("not shown");
  });

  it("draws module edges from imports, not from a model", () => {
    const modules = selectModules(files);
    const page = renderGlobalMap({ ...base, files }, modules);
    expect(page).toContain("mermaid");
    expect(page).toMatch(/m\d+ --> m\d+/);
  });

  it("records the extractor so a thin page is visible", () => {
    const page = renderGlobalMap(
      { ...base, extractor: "regex", files },
      selectModules(files),
    );
    expect(page).toContain("`regex`");
  });
});

describe("buildMapPages", () => {
  it("writes the global page and one page per module", () => {
    const files = Array.from({ length: 5 }, (_, i) => file(`src/a/f${i}.ts`, 1));
    const { pages, modules } = buildMapPages({ ...base, files });
    expect(modules).toHaveLength(1);
    expect(pages.map((page) => page.path).sort()).toEqual([
      "code-map/index.md",
      "code-map/src-a.md",
    ]);
  });
});

describe("normaliseSymbols", () => {
  it("flattens a hierarchical document", () => {
    const symbols = normaliseSymbols([
      {
        name: "MemoryStore",
        kind: 5,
        range: { start: { line: 9 }, end: { line: 40 } },
        children: [
          { name: "write", kind: 6, range: { start: { line: 20 }, end: { line: 25 } } },
        ],
      },
    ], ["", "", "", "", "", "", "", "", "", "export class MemoryStore {"]);
    expect(symbols.map((s) => `${s.container ?? ""}:${s.name}:${s.kind}`)).toEqual([
      ":MemoryStore:class",
      "MemoryStore:write:method",
    ]);
    expect(symbols[0]?.signature).toBe("export class MemoryStore {");
  });

  it("reads a flat SymbolInformation answer", () => {
    const symbols = normaliseSymbols([
      {
        name: "main",
        kind: 12,
        location: { uri: "file:///x", range: { start: { line: 0 }, end: { line: 0 } } },
      },
    ]);
    expect(symbols[0]).toMatchObject({ name: "main", kind: "function", line: 1 });
  });

  it("formats a symbol on one line", () => {
    expect(
      formatSymbol({
        name: "write",
        kind: "method",
        container: "MemoryStore",
        line: 20,
        endLine: 25,
        signature: "write(path: string)",
      }),
    ).toBe("20: method MemoryStore.write — write(path: string)");
  });
});

describe("extractImports", () => {
  const files = new Set([
    "src/a.ts",
    "src/b.ts",
    "src/lib/index.ts",
    "src/main.rs",
    "src/engine/mod.rs",
    "pkg/__init__.py",
    "pkg/x.py",
    "internal/store/store.go",
  ]);

  it("resolves relative TypeScript imports and drops packages", () => {
    const text = [
      'import { a } from "./a";',
      'import type { B } from "./b.ts";',
      'import x from "react";',
      'export { c } from "./lib";',
    ].join("\n");
    expect(extractImports("src/b.ts", text, files)).toEqual([
      "src/a.ts",
      "src/lib/index.ts",
    ]);
  });

  it("resolves crate-relative Rust modules and ignores external crates", () => {
    const text = ["use crate::engine::mod;", "use serde::Deserialize;", "mod engine;"].join("\n");
    expect(extractImports("src/main.rs", text, files)).toEqual(["src/engine/mod.rs"]);
  });

  it("resolves a python package import", () => {
    expect(extractImports("pkg/x.py", "from pkg import y\n", files)).toEqual([
      "pkg/__init__.py",
    ]);
    // Importing the file you are in is not an edge.
    expect(extractImports("pkg/x.py", "import pkg.x\n", new Set([...files, "main.py"]))).toEqual([]);
    expect(
      extractImports("main.py", "import pkg.x\n", new Set([...files, "main.py"])),
    ).toEqual(["pkg/x.py"]);
    expect(
      extractImports("pkg/x.py", "from . import y\n", new Set(["pkg/x.py", "pkg/__init__.py"])),
    ).toEqual(["pkg/__init__.py"]);
  });

  it("knows which files it scans", () => {
    expect(languageOf("a.ts")).toBe("ts");
    expect(languageOf("a.rs")).toBe("rust");
    expect(languageOf("a.py")).toBe("python");
    expect(languageOf("a.go")).toBe("go");
    expect(languageOf("a.md")).toBeNull();
  });
});
