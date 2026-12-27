import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseVerify, renderVerify, runVerify, verifyLine } from "./verify.ts";
import type { ProcessResult } from "../util/process.ts";

function checkOf(text: string) {
  const parsed = parseVerify(text);
  if (!("check" in parsed)) throw new Error(`expected a check from: ${text}`);
  return parsed.check;
}

function result(partial: Partial<ProcessResult>): ProcessResult {
  return { code: 0, stdout: "", stderr: "", ...partial };
}

describe("parseVerify", () => {
  it("parses each operation", () => {
    expect(parseVerify("path-exists src/**/*.ts")).toEqual({
      check: { op: "path-exists", glob: "src/**/*.ts" },
    });
    expect(parseVerify("verify: path-gone **/*.ts")).toEqual({
      check: { op: "path-gone", glob: "**/*.ts" },
    });
    expect(checkOf('grep package.json "rust"')).toEqual({
      op: "grep",
      glob: "package.json",
      pattern: '"rust"',
    });
    expect(checkOf("script test")).toEqual({ op: "script", name: "test" });
    expect(checkOf("pipeline-green")).toEqual({ op: "pipeline-green" });
  });

  it("keeps a pattern that contains spaces", () => {
    expect(checkOf("grep src/**/*.ts import x from")).toEqual({
      op: "grep",
      glob: "src/**/*.ts",
      pattern: "import x from",
    });
  });

  it("refuses what could escape the checkout or inject a command", () => {
    expect(parseVerify("path-exists /etc/passwd")).toHaveProperty("error");
    expect(parseVerify("path-exists ../../etc/passwd")).toHaveProperty("error");
    expect(parseVerify("path-exists")).toHaveProperty("error");
    expect(parseVerify("script test; rm -rf /")).toHaveProperty("error");
    expect(parseVerify("pipeline-green now")).toHaveProperty("error");
    expect(parseVerify("rm -rf /")).toHaveProperty("error");
  });

  it("round-trips through render", () => {
    for (const text of [
      "path-exists src/a.ts",
      "grep package.json \"rust\"",
      "script test",
      "pipeline-green",
    ]) {
      const parsed = parseVerify(text);
      if ("check" in parsed) expect(parseVerify(renderVerify(parsed.check))).toEqual(parsed);
    }
  });
});

describe("runVerify", () => {
  it("passes path-exists when a file matches", async () => {
    const run = vi.fn(async () => result({ stdout: "src/a.ts\0src/b.ts\0" }));
    const out = await runVerify({ op: "path-exists", glob: "src/**/*.ts" }, {
      dir: "/repo",
      run,
    });
    expect(out.ok).toBe(true);
    expect(run).toHaveBeenCalledWith(
      "rg",
      ["--files", "--glob", "src/**/*.ts", "--null"],
      expect.anything(),
    );
  });

  it("fails path-gone while a matching file remains", async () => {
    const out = await runVerify({ op: "path-gone", glob: "**/*.ts" }, {
      dir: "/repo",
      run: async () => result({ stdout: "src/legacy.ts\0" }),
    });
    expect(out).toMatchObject({ ok: false });
    expect(out.detail).toContain("legacy.ts");
  });

  it("treats rg exit 1 as no match rather than an error", async () => {
    const out = await runVerify({ op: "path-exists", glob: "x" }, {
      dir: "/repo",
      run: async () => result({ code: 1 }),
    });
    expect(out).toMatchObject({ ok: false });
    expect(out.unavailable).toBeUndefined();
  });

  it("matches with rg's pattern as an argument, never a shell string", async () => {
    const run = vi.fn(async () => result({ stdout: "src/a.ts\n" }));
    await runVerify({ op: "grep", glob: "src/**/*.ts", pattern: "rust" }, {
      dir: "/repo",
      run,
    });
    expect(run).toHaveBeenCalledWith(
      "rg",
      ["--files-with-matches", "--glob", "src/**/*.ts", "--", "rust"],
      expect.anything(),
    );
  });

  it("matches a grep check through the real runner with stdin at EOF", async () => {
    const dir = await mkdtemp(join(tmpdir(), "verify-grep-"));
    const bin = join(dir, "bin");
    const previousPath = process.env.PATH;
    try {
      await mkdir(bin, { recursive: true });
      // The CI test image has no ripgrep. This stand-in blocks while stdin is
      // an open pipe, as rg does, and answers only when it sees EOF.
      const rg = join(bin, "rg");
      await writeFile(
        rg,
        "#!/usr/bin/env node\nprocess.stdin.resume();\nprocess.stdin.on('end', () => process.stdout.write('a.ts\\n'));\n",
      );
      await chmod(rg, 0o755);
      await writeFile(join(dir, "a.ts"), "export const x = 1\n");
      process.env.PATH = `${bin}:${previousPath ?? ""}`;
      const out = await runVerify(
        { op: "grep", glob: "*.ts", pattern: "export const" },
        { dir, timeoutMs: 2000 },
      );
      expect(out).toMatchObject({ ok: true });
      expect(out.timedOut).toBeUndefined();
      expect(out.detail).toContain("a.ts");
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a script the manifest does not declare", async () => {
    const out = await runVerify({ op: "script", name: "rm-everything" }, {
      dir: "/repo",
      run: async () => result({}),
      readManifest: async () => ({ scripts: { test: "vitest" } }),
    });
    expect(out).toMatchObject({ ok: false, unavailable: true });
  });

  it("runs a declared script and reports its exit code", async () => {
    const run = vi.fn(async () => result({ code: 2, stderr: "boom" }));
    const out = await runVerify({ op: "script", name: "test" }, {
      dir: "/repo",
      run,
      readManifest: async () => ({ scripts: { test: "vitest" } }),
    });
    expect(out.ok).toBe(false);
    expect(run).toHaveBeenCalledWith("npm", ["run", "--silent", "test"], expect.anything());
    expect(out.detail).toContain("boom");
  });

  it("reports a missing pipeline client as unavailable, not as a pass", async () => {
    const out = await runVerify({ op: "pipeline-green" }, { dir: "/repo" });
    expect(out).toMatchObject({ ok: false, unavailable: true });
  });

  it("passes a pipeline answer's unavailable flag through and marks a throw unavailable", async () => {
    const unavailable = await runVerify({ op: "pipeline-green" }, {
      dir: "/repo",
      pipelineGreen: async () => ({
        ok: false,
        unavailable: true,
        detail: "pipeline request failed: 403",
      }),
    });
    expect(unavailable).toMatchObject({
      ok: false,
      unavailable: true,
      detail: "pipeline request failed: 403",
    });
    const thrown = await runVerify({ op: "pipeline-green" }, {
      dir: "/repo",
      pipelineGreen: async () => {
        throw new Error("ECONNRESET");
      },
    });
    expect(thrown).toMatchObject({ ok: false, unavailable: true });
    expect(thrown.detail).toContain("ECONNRESET");
  });

  it("reports a runner that cannot spawn as unavailable", async () => {
    const rg = await runVerify({ op: "path-exists", glob: "x" }, {
      dir: "/repo",
      run: async () => {
        throw new Error("spawn rg ENOENT");
      },
    });
    expect(rg).toMatchObject({ ok: false, unavailable: true });
    expect(rg.detail).toContain("spawn rg ENOENT");
    const npm = await runVerify({ op: "script", name: "test" }, {
      dir: "/repo",
      readManifest: async () => ({ scripts: { test: "vitest" } }),
      run: async () => {
        throw new Error("spawn npm ENOENT");
      },
    });
    expect(npm).toMatchObject({ ok: false, unavailable: true });
    expect(npm.detail).toContain("spawn npm ENOENT");
  });

  it("marks a check cut off at the timeout as timed out, not just failed", async () => {
    const out = await runVerify({ op: "script", name: "slow" }, {
      dir: "/repo",
      timeoutMs: 50,
      run: async () => result({ code: 124, stderr: "timed out after 50ms" }),
      readManifest: async () => ({ scripts: { slow: "sleep 10" } }),
    });
    expect(out).toMatchObject({
      ok: false,
      timedOut: true,
      detail: "timed out after 50ms",
    });
    expect(verifyLine({ op: "script", name: "slow" }, out)).toBe(
      "script slow -> timed-out: timed out after 50ms",
    );
  });
});

describe("verifyLine", () => {
  it("names the state on one line", () => {
    expect(
      verifyLine(
        { op: "path-exists", glob: "a.ts" },
        { ok: true, detail: "a.ts" },
      ),
    ).toBe("path-exists a.ts -> ok: a.ts");
    expect(
      verifyLine(
        { op: "pipeline-green" },
        { ok: false, unavailable: true, detail: "no pipeline client" },
      ),
    ).toBe("pipeline-green -> unavailable: no pipeline client");
  });
});
