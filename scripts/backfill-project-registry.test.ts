import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseProjectRegistry } from "../src/indexer/registry.ts";
import type { MemoryGitlabConfig } from "../src/memory/gitlab-api.ts";
import type { MemoryRepo } from "../src/memory/repo.ts";
import { main } from "./backfill-project-registry.ts";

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

async function commitFile(
  repo: MemoryRepo,
  path: string,
  content: string,
  date: string,
  message = `add ${path}`,
) {
  const abs = join(repo.dir, path);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf8");
  git(repo.dir, ["add", path]);
  git(
    repo.dir,
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example",
      "commit",
      "-m",
      message,
    ],
    {
      GIT_AUTHOR_DATE: `${date}T12:00:00Z`,
      GIT_COMMITTER_DATE: `${date}T12:00:00Z`,
    },
  );
}

async function wikiRepo(): Promise<{ repo: MemoryRepo; root: string }> {
  const root = await mkdtemp(join(tmpdir(), "agency-registry-backfill-"));
  const remote = join(root, "remote.git");
  const work = join(root, "wiki");
  await mkdir(remote);
  await mkdir(work);
  git(remote, ["-c", "init.defaultBranch=main", "init", "--bare"]);
  await writeFile(join(work, "README.md"), "# Wiki\n", "utf8");
  git(work, ["-c", "init.defaultBranch=main", "init", "-b", "main"]);
  git(work, ["add", "-A"]);
  git(
    work,
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example",
      "commit",
      "-m",
      "init",
    ],
    {
      GIT_AUTHOR_DATE: "2026-01-01T12:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-01T12:00:00Z",
    },
  );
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
  return { repo, root };
}

function jsonResponse(body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json", ...headers },
  });
}

function forgeFetch(opts: {
  projects: string[];
  fail?: "group" | "listing";
  status?: number;
}) {
  const urls: string[] = [];
  const fetchImpl = async (
    input: string | URL | Request,
    _init?: RequestInit,
  ) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/groups/") && !url.includes("/projects")) {
      if (opts.fail === "group") {
        return new Response("Forbidden", { status: opts.status ?? 403 });
      }
      return jsonResponse({ id: 42 });
    }
    if (url.includes("/groups/42/projects")) {
      if (opts.fail === "listing") {
        return new Response("Server Error", { status: opts.status ?? 500 });
      }
      const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? "1");
      const pageSize = 100;
      const start = (page - 1) * pageSize;
      const rows = opts.projects.slice(start, start + pageSize).map((path) => ({
        path_with_namespace: path,
      }));
      const next = start + pageSize < opts.projects.length
        ? String(page + 1)
        : "";
      return jsonResponse(rows, {
        "x-next-page": next,
        "x-per-page": String(pageSize),
      });
    }
    return new Response("unexpected", { status: 500 });
  };
  return { fetchImpl, urls };
}

function capture() {
  const lines: string[] = [];
  return {
    log: (...args: unknown[]) => lines.push(args.join(" ")),
    logError: (...args: unknown[]) => lines.push(args.join(" ")),
    lines,
  };
}

const LIVE_FILLER = Array.from(
  { length: 98 },
  (_, i) => `slopkit/filler-${String(i).padStart(3, "0")}`,
);
const LIVE_PROJECTS = [
  "slopkit/agency",
  "slopkit/cram",
  ...LIVE_FILLER,
  "slopkit/dev-agency/test-live",
];

async function seedPages(repo: MemoryRepo) {
  await commitFile(
    repo,
    "shared/projects/slopkit--agency/index.md",
    "# Agency\n\nAgency lead paragraph.\n",
    "2026-11-20",
  );
  await commitFile(
    repo,
    "shared/projects/slopkit--cram/index.md",
    "# Cram\n\nCram lead paragraph.\n",
    "2026-11-21",
  );
  await commitFile(
    repo,
    "shared/projects/slopkit--dev-agency--test-live/index.md",
    "# Live test\n\nA live test project lead.\n",
    "2026-11-22",
  );
  await commitFile(
    repo,
    "shared/projects/slopkit--dead/index.md",
    "# Dead\n\nNo forge project.\n",
    "2026-11-23",
  );
  await commitFile(
    repo,
    "shared/projects/slopkit-rig.md",
    "loose\n",
    "2026-11-24",
  );
  await commitFile(
    repo,
    "shared/projects/slopkit-rig-ci-runners.md",
    "loose\n",
    "2026-11-24",
  );
}

describe("backfill-project-registry", () => {
  it("reports would-write rows and named skips on dry run, writing nothing", async () => {
    const { repo } = await wikiRepo();
    await seedPages(repo);
    const before = commitCount(repo.dir);
    const { fetchImpl, urls } = forgeFetch({ projects: LIVE_PROJECTS });
    const { log, logError, lines } = capture();

    const code = await main({
      argv: [],
      cfg,
      now: Date.parse("2026-12-25T00:00:00Z"),
      fetchImpl,
      ensureRepo: async () => repo,
      log,
      logError,
    });

    expect(code).toBe(0);
    expect(commitCount(repo.dir)).toBe(before);
    await expect(readFile(join(repo.dir, "shared/projects/index.md"), "utf8"))
      .rejects.toThrow();
    expect(lines.some((line) => line.includes("slopkit--agency -> slopkit/agency")))
      .toBe(true);
    expect(lines.some((line) => line.includes("slopkit--cram -> slopkit/cram")))
      .toBe(true);
    expect(
      lines.some((line) =>
        line.includes("slopkit--dev-agency--test-live -> slopkit/dev-agency/test-live")
      ),
    ).toBe(true);
    expect(lines.some((line) => line.includes("skip") && line.includes("slopkit--dead")))
      .toBe(true);
    expect(
      lines.some((line) => line.includes("slopkit-rig.md") && line.includes("loose")),
    ).toBe(true);
    expect(lines.at(-1)).toContain("registered=3");
    expect(lines.at(-1)).toContain("skipped_dead=1");
    expect(lines.at(-1)).toContain("skipped_loose=2");
    expect(lines.at(-1)).toContain("dry-run=true");
    // Two pages were read, the listings asked for subgroups.
    expect(urls).toHaveLength(3);
    expect(urls[1]).toContain("include_subgroups=true");
    expect(urls[1]).toContain("page=1");
    expect(urls[2]).toContain("page=2");
  });

  it("writes rows in one commit with page dates, and a second apply commits nothing", async () => {
    const { repo } = await wikiRepo();
    await seedPages(repo);
    const before = commitCount(repo.dir);
    const { fetchImpl } = forgeFetch({ projects: LIVE_PROJECTS });
    const first = capture();

    const code = await main({
      argv: ["--apply"],
      cfg,
      now: Date.parse("2026-12-25T00:00:00Z"),
      fetchImpl,
      ensureRepo: async () => repo,
      log: first.log,
      logError: first.logError,
    });

    expect(code).toBe(0);
    expect(commitCount(repo.dir)).toBe(before + 1);
    expect(first.lines.some((line) => line.includes("slopkit--dead"))).toBe(true);
    expect(first.lines.at(-1)).toContain("registered=3");
    expect(first.lines.at(-1)).toContain("committed=true");
    const registry = await readFile(
      join(repo.dir, "shared/projects/index.md"),
      "utf8",
    );
    const rows = parseProjectRegistry(registry);
    expect(rows.map((row) => row.project).sort()).toEqual([
      "slopkit/agency",
      "slopkit/cram",
      "slopkit/dev-agency/test-live",
    ]);
    for (const row of rows) {
      await expect(readFile(join(repo.dir, row.page), "utf8")).resolves.toContain(
        "lead",
      );
    }
    expect(rows.find((row) => row.slug === "slopkit--agency")?.updated).toBe(
      "2026-11-20",
    );
    expect(rows.find((row) => row.slug === "slopkit--cram")?.updated).toBe(
      "2026-11-21",
    );
    expect(
      rows.find((row) => row.slug === "slopkit--dev-agency--test-live")?.updated,
    ).toBe("2026-11-22");

    const second = capture();
    const code2 = await main({
      argv: ["--apply"],
      cfg,
      now: Date.parse("2026-12-26T00:00:00Z"),
      fetchImpl,
      ensureRepo: async () => repo,
      log: second.log,
      logError: second.logError,
    });
    expect(code2).toBe(0);
    expect(commitCount(repo.dir)).toBe(before + 1);
    expect(second.lines.at(-1)).toContain("registered=0");
    expect(second.lines.at(-1)).toContain("unchanged=3");
    expect(second.lines.at(-1)).toContain("skipped_loose=2");
    expect(second.lines.at(-1)).toContain("committed=false");
  });

  it("names an ambiguous slug with both candidates and registers no row for it", async () => {
    const { repo } = await wikiRepo();
    await commitFile(
      repo,
      "shared/projects/slopkit--agency/index.md",
      "# Agency\n\nAgency lead.\n",
      "2026-11-20",
    );
    await commitFile(
      repo,
      "shared/projects/slopkit--a--b/index.md",
      "# Ambiguous\n\nAmbiguous page.\n",
      "2026-11-21",
    );
    const { fetchImpl } = forgeFetch({
      projects: ["slopkit/agency", "slopkit/a--b", "slopkit/a---b"],
    });
    const { log, logError, lines } = capture();

    const code = await main({
      argv: ["--apply"],
      cfg,
      now: Date.parse("2026-12-25T00:00:00Z"),
      fetchImpl,
      ensureRepo: async () => repo,
      log,
      logError,
    });

    expect(code).toBe(1);
    expect(
      lines.some((line) =>
        line.includes("slopkit--a--b") &&
        line.includes("slopkit/a--b") &&
        line.includes("slopkit/a---b")
      ),
    ).toBe(true);
    const rows = parseProjectRegistry(
      await readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
    );
    expect(rows.map((row) => row.project)).toEqual(["slopkit/agency"]);
  });

  for (const status of [403, 500]) {
    it(`exits non-zero on a ${status} listing, writes nothing, and reports no unknown pages`, async () => {
      const { repo } = await wikiRepo();
      await seedPages(repo);
      const before = commitCount(repo.dir);
      const ensureRepo = vi.fn(async () => repo);
      const { fetchImpl } = forgeFetch({
        projects: LIVE_PROJECTS,
        fail: "listing",
        status,
      });
      const { log, logError, lines } = capture();

      const code = await main({
        argv: ["--apply"],
        cfg,
        now: Date.parse("2026-12-25T00:00:00Z"),
        fetchImpl,
        ensureRepo,
        log,
        logError,
      });

      expect(code).not.toBe(0);
      expect(ensureRepo).not.toHaveBeenCalled();
      expect(commitCount(repo.dir)).toBe(before);
      await expect(
        readFile(join(repo.dir, "shared/projects/index.md"), "utf8"),
      ).rejects.toThrow();
      expect(lines.some((line) => line.includes("list projects"))).toBe(true);
      expect(lines.some((line) => line.includes(String(status)))).toBe(true);
      expect(lines.some((line) => line.includes("slopkit--agency"))).toBe(false);
    });
  }
});
