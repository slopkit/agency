import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseProjectRegistry } from "../indexer/registry.ts";
import type { MemoryGitlabConfig } from "../memory/gitlab-api.ts";
import type { MemoryRepo } from "../memory/repo.ts";
import {
  runIndexerMap,
  type IndexerMapDeps,
} from "./indexer-map.ts";

const cfg: MemoryGitlabConfig = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "t",
  groupPath: "slopkit",
  projectPath: "kit-memory-flat-wiki",
};

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function commitCount(dir: string): number {
  return Number(git(dir, ["rev-list", "--count", "HEAD"]).trim());
}

async function writePage(repo: MemoryRepo, path: string, content: string) {
  const abs = join(repo.dir, path);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf8");
}

async function commitAll(repo: MemoryRepo, message: string) {
  git(repo.dir, ["add", "-A"]);
  git(repo.dir, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example",
    "commit",
    "-m",
    message,
  ]);
}

async function wikiRepo(): Promise<{ repo: MemoryRepo; work: string }> {
  const root = await mkdtemp(join(tmpdir(), "agency-indexer-map-"));
  const remote = join(root, "remote.git");
  const work = join(root, "wiki");
  await mkdir(remote);
  await mkdir(work);
  git(remote, ["-c", "init.defaultBranch=main", "init", "--bare"]);
  await mkdir(join(work, "shared"), { recursive: true });
  await writeFile(join(work, "shared/index.md"), "# Shared\n", "utf8");
  git(work, ["-c", "init.defaultBranch=main", "init", "-b", "main"]);
  git(work, ["add", "-A"]);
  git(work, [
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example",
    "commit",
    "-m",
    "init",
  ]);
  git(work, ["remote", "add", "origin", remote]);
  git(work, ["push", "-u", "origin", "main"]);
  const repo: MemoryRepo = {
    dir: work,
    project: {
      id: 1,
      pathWithNamespace: "slopkit/kit-memory-flat-wiki",
      httpUrlToRepo: remote,
      defaultBranch: "main",
    },
    branch: "main",
  };
  return { repo, work };
}

function depsFor(repo: MemoryRepo): IndexerMapDeps {
  const extract: NonNullable<IndexerMapDeps["extractFiles"]> = async () => ({
    extractor: "regex",
    files: [{ path: "src/a.ts", symbols: [], imports: [] }],
  });
  return {
    cfg,
    ensureRepo: async () => repo,
    listSourceFiles: async () => ["src/a.ts"],
    extractFiles: extract,
  };
}

describe("runIndexerMap registry row", () => {
  it("writes the map pages and the registry table in one commit on the configured wiki", async () => {
    const { repo } = await wikiRepo();
    await writePage(
      repo,
      "shared/projects/slopkit--agency/index.md",
      "# Agency\n\nThe agency package: roles, relay, memory tools.\n",
    );
    await commitAll(repo, "page");
    const before = commitCount(repo.dir);

    const result = await runIndexerMap({
      projectDir: repo.dir,
      projectPath: "slopkit/agency",
      commit: "aaaa1111",
      now: "2026-12-25",
    }, depsFor(repo));

    expect(result.error).toBe("");
    expect(result.rebuilt).toBe(true);
    expect(result.committed).toBe(true);
    expect(commitCount(repo.dir)).toBe(before + 1);
    const changed = git(repo.dir, ["show", "--name-only", "--format=", "HEAD"])
      .trim().split("\n");
    expect(changed).toContain("shared/projects/index.md");
    expect(changed).toContain("shared/projects/slopkit--agency/code-map/index.md");
    expect(changed).toContain("shared/projects/slopkit--agency/meta.md");

    const registry = await readFile(
      join(repo.dir, "shared/projects/index.md"),
      "utf8",
    );
    expect(registry).toContain("discovery aid");
    expect(parseProjectRegistry(registry)).toEqual([{
      slug: "slopkit--agency",
      project: "slopkit/agency",
      page: "shared/projects/slopkit--agency/index.md",
      summary: "The agency package: roles, relay, memory tools.",
      updated: "2026-12-25",
    }]);
    const pagePath = parseProjectRegistry(registry)[0]?.page ?? "";
    await expect(readFile(join(repo.dir, pagePath), "utf8")).resolves.toContain(
      "The agency package",
    );
  });

  it("leaves the first project's row byte-identical when a second project maps", async () => {
    const { repo } = await wikiRepo();
    await writePage(
      repo,
      "shared/projects/slopkit--agency/index.md",
      "# Agency\n\nAgency summary.\n",
    );
    await writePage(
      repo,
      "shared/projects/slopkit--other/index.md",
      "# Other\n\nOther summary.\n",
    );
    await commitAll(repo, "pages");
    const deps = depsFor(repo);

    await runIndexerMap({
      projectDir: repo.dir,
      projectPath: "slopkit/agency",
      commit: "aaaa1111",
      now: "2026-12-25",
    }, deps);
    const first = parseProjectRegistry(
      await readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
    ).find((row) => row.slug === "slopkit--agency");
    const firstLine = (await readFile(
      join(repo.dir, "shared/projects/index.md"),
      "utf8",
    )).split("\n").find((line) => line.includes("slopkit--agency"));

    await runIndexerMap({
      projectDir: repo.dir,
      projectPath: "slopkit/other",
      commit: "bbbb2222",
      now: "2026-12-26",
    }, deps);

    const registry = await readFile(
      join(repo.dir, "shared/projects/index.md"),
      "utf8",
    );
    expect(registry.split("\n").find((line) => line.includes("slopkit--agency")))
      .toBe(firstLine);
    expect(parseProjectRegistry(registry)).toHaveLength(2);
    expect(first?.page).toBe("shared/projects/slopkit--agency/index.md");
    for (const row of parseProjectRegistry(registry)) {
      await expect(readFile(join(repo.dir, row.page), "utf8")).resolves.toContain(
        "summary",
      );
    }
  });

  it("restores a missing row on an unchanged commit, then commits nothing", async () => {
    const { repo } = await wikiRepo();
    await writePage(
      repo,
      "shared/projects/slopkit--agency/index.md",
      "# Agency\n\nAgency summary.\n",
    );
    await commitAll(repo, "page");
    const deps = depsFor(repo);
    const env = {
      projectDir: repo.dir,
      projectPath: "slopkit/agency",
      commit: "aaaa1111",
      now: "2026-12-25",
    };
    await runIndexerMap(env, deps);
    const withRow = await readFile(
      join(repo.dir, "shared/projects/index.md"),
      "utf8",
    );

    await writeFile(
      join(repo.dir, "shared/projects/index.md"),
      withRow.split("\n").filter((line) => !line.includes("slopkit--agency")).join("\n"),
      "utf8",
    );
    await commitAll(repo, "drop row");
    const beforeRestore = commitCount(repo.dir);

    const restored = await runIndexerMap(env, deps);
    expect(restored.rebuilt).toBe(false);
    expect(restored.committed).toBe(true);
    expect(commitCount(repo.dir)).toBe(beforeRestore + 1);
    expect(
      parseProjectRegistry(
        await readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
      ),
    ).toHaveLength(1);

    const unchanged = await runIndexerMap({ ...env, now: "2026-12-26" }, deps);
    expect(unchanged.rebuilt).toBe(false);
    expect(unchanged.committed).toBe(false);
    expect(commitCount(repo.dir)).toBe(beforeRestore + 1);
    expect(git(repo.dir, ["status", "--porcelain"]).trim()).toBe("");
    expect(
      parseProjectRegistry(
        await readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
      )[0]?.updated,
    ).toBe("2026-12-25");
  });

  it("writes an empty summary before the page exists, then picks up the lead", async () => {
    const { repo } = await wikiRepo();
    const deps = depsFor(repo);
    const env = {
      projectDir: repo.dir,
      projectPath: "slopkit/fresh",
      commit: "cccc3333",
      now: "2026-12-25",
    };

    await runIndexerMap(env, deps);
    const first = parseProjectRegistry(
      await readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
    )[0];
    expect(first?.summary).toBe("");
    expect(first?.updated).toBe("2026-12-25");

    await writePage(
      repo,
      "shared/projects/slopkit--fresh/index.md",
      "# Fresh\n\nThe fresh project leads with `a | b`.\n",
    );
    await commitAll(repo, "add page");
    const result = await runIndexerMap({ ...env, now: "2026-12-26" }, deps);
    expect(result.committed).toBe(true);
    const updated = parseProjectRegistry(
      await readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
    )[0];
    expect(updated?.summary).toBe("The fresh project leads with `a | b`.");
    expect(updated?.updated).toBe("2026-12-26");
  });
});
