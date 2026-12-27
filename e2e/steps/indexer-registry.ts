/**
 * Steps for the project registry: the map run's row and the one-time backfill.
 *
 * The product is a CLI with no URL of its own. The suite runs the real job
 * entries from this checkout (`src/cli/indexer-map.ts` and
 * `scripts/backfill-project-registry.ts`) against a local GitLab API server
 * and a local bare wiki repository, so the registry page, the commits and the
 * console lines are produced by the product, not by a copy of it.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

type SeedPage = { path: string; content: string; date?: string };

type RegistryState = {
  root: string;
  remote: string;
  admin: string;
  projectDir: string;
  scratchDir: string;
  servers: Array<{ close: () => Promise<void> }>;
  apiUrl: string;
  liveProjects: string[];
  listingStatus: number;
  apiRequests: string[];
  stdout: string;
  stderr: string;
  exitCode: number | null;
  commitsBefore: number;
  commitsAfter: number;
  handRow: string;
  today: string;
};

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function state(ctx: Context): RegistryState {
  return ctx.state as unknown as RegistryState;
}

function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    Promise.resolve(handler(req, res)).catch((error: unknown) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("local fake server did not bind a port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** GitLab's REST contract for the wiki project and the group project listing. */
async function gitlabServer(
  s: RegistryState,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const decoded = decodeURIComponent(url.pathname);
    s.apiRequests.push(`${req.method} ${decoded}${url.search}`);

    if (
      req.method === "GET" &&
      decoded === "/api/v4/projects/slopkit/kit-memory-flat-wiki"
    ) {
      return json(res, 200, {
        id: 77,
        path_with_namespace: "slopkit/kit-memory-flat-wiki",
        http_url_to_repo: s.remote,
        default_branch: "main",
        web_url: "https://gitlab.example/slopkit/kit-memory-flat-wiki",
      });
    }
    if (req.method === "GET" && decoded === "/api/v4/groups/slopkit") {
      return json(res, 200, { id: 42 });
    }
    if (req.method === "GET" && decoded === "/api/v4/groups/42/projects") {
      if (s.listingStatus !== 200) {
        return json(res, s.listingStatus, { message: "listing failed" });
      }
      const page = Number(url.searchParams.get("page") ?? "1");
      const pageSize = 100;
      const start = (page - 1) * pageSize;
      const rows = s.liveProjects.slice(start, start + pageSize).map((project, i) => ({
        id: 1000 + start + i,
        path_with_namespace: project,
        archived: false,
      }));
      const next = start + pageSize < s.liveProjects.length ? String(page + 1) : "";
      return json(res, 200, rows, {
        "x-next-page": next,
        "x-per-page": String(pageSize),
      });
    }
    json(res, 404, { message: `no fake GitLab route for ${req.method} ${decoded}` });
  });
}

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const GIT_IDENTITY = { GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example" };

function commitAll(admin: string, message: string, date: string): void {
  git(admin, ["add", "-A"]);
  git(
    admin,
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
      ...GIT_IDENTITY,
      GIT_AUTHOR_DATE: `${date}T12:00:00Z`,
      GIT_COMMITTER_DATE: `${date}T12:00:00Z`,
    },
  );
}

async function writeAt(
  base: string,
  rel: string,
  content: string,
): Promise<void> {
  const abs = path.join(base, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf8");
}

/** One scenario's throwaway wiki, project checkout and fake GitLab API. */
async function newWorkspace(opts: {
  pages: SeedPage[];
  extraFiles?: Array<{ path: string; content: string; date?: string }>;
  registry?: string;
  projectFiles?: boolean;
}): Promise<RegistryState> {
  const root = await mkdtemp(path.join(tmpdir(), "agency-hunt-registry-"));
  const remote = path.join(root, "wiki.git");
  const admin = path.join(root, "wiki");
  const projectDir = path.join(root, "project");
  const scratchDir = path.join(root, "scratch");
  await mkdir(remote);
  await mkdir(admin);
  await mkdir(projectDir);
  await mkdir(scratchDir);

  git(remote, ["-c", "init.defaultBranch=main", "init", "--bare"]);
  git(admin, ["-c", "init.defaultBranch=main", "init", "-b", "main"]);
  await writeAt(admin, "shared/index.md", "# Shared\n");
  await writeAt(admin, "roles/indexer/index.md", "# Role memory\n");
  await writeAt(admin, "roles/indexer/timeline.md", "# Timeline\n");
  commitAll(admin, "init", "2026-11-01");
  git(admin, ["remote", "add", "origin", remote]);
  git(admin, ["push", "-u", "origin", "main"]);

  for (const page of opts.pages) {
    await writeAt(admin, page.path, page.content);
    commitAll(admin, `add ${page.path}`, page.date ?? "2026-11-20");
  }
  for (const file of opts.extraFiles ?? []) {
    await writeAt(admin, file.path, file.content);
    commitAll(admin, `add ${file.path}`, file.date ?? "2026-11-20");
  }
  if (opts.registry !== undefined) {
    await writeAt(admin, "shared/projects/index.md", opts.registry);
    commitAll(admin, "seed registry", "2026-11-25");
  }
  git(admin, ["push", "origin", "main"]);

  if (opts.projectFiles) {
    await writeAt(projectDir, "src/a.ts", "export function hello() { return 1; }\n");
  }

  const s: RegistryState = {
    root,
    remote,
    admin,
    projectDir,
    scratchDir,
    servers: [],
    apiUrl: "",
    liveProjects: [],
    listingStatus: 200,
    apiRequests: [],
    stdout: "",
    stderr: "",
    exitCode: null,
    commitsBefore: 0,
    commitsAfter: 0,
    handRow: "",
    today: new Date().toISOString().slice(0, 10),
  };
  const server = await gitlabServer(s);
  s.servers.push(server);
  s.apiUrl = server.url;
  return s;
}

function attach(ctx: Context, s: RegistryState): RegistryState {
  ctx.state = s as unknown as Record<string, unknown>;
  return s;
}

function remoteCommits(s: RegistryState): number {
  return Number(
    git(s.root, ["--git-dir", s.remote, "rev-list", "--count", "main"]).trim(),
  );
}

function originShow(s: RegistryState, file: string): string {
  return git(s.root, ["--git-dir", s.remote, "show", `main:${file}`]);
}

function originHas(s: RegistryState, file: string): boolean {
  try {
    git(s.root, ["--git-dir", s.remote, "cat-file", "-e", `main:${file}`]);
    return true;
  } catch {
    return false;
  }
}

function originChangedFiles(s: RegistryState): string[] {
  return git(s.root, [
    "--git-dir",
    s.remote,
    "show",
    "--name-only",
    "--format=",
    "main",
  ]).trim().split("\n").filter(Boolean);
}

async function pullAdmin(s: RegistryState): Promise<void> {
  git(s.admin, ["pull", "--ff-only", "origin", "main"]);
}

async function addPage(s: RegistryState, rel: string, content: string): Promise<void> {
  await pullAdmin(s);
  await writeAt(s.admin, rel, content);
  commitAll(s.admin, `add ${rel}`, s.today);
  git(s.admin, ["push", "origin", "main"]);
}

async function removeRow(s: RegistryState, slug: string): Promise<void> {
  await pullAdmin(s);
  const abs = path.join(s.admin, "shared/projects/index.md");
  const current = await readFile(abs, "utf8");
  const next = current
    .split("\n")
    .filter((line) => !line.includes(`\`${slug}\``))
    .join("\n");
  await writeFile(abs, next, "utf8");
  commitAll(s.admin, `drop ${slug} row`, s.today);
  git(s.admin, ["push", "origin", "main"]);
}

type Row = {
  slug: string;
  project: string;
  page: string;
  summary: string;
  updated: string;
};

/** A plain markdown read of the table: no product parser is reused. */
function registryRows(markdown: string): Row[] {
  const rows: Row[] = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("| `")) continue;
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    rows.push({
      slug: (cells[0] ?? "").replace(/^`|`$/g, ""),
      project: (cells[1] ?? "").replace(/^`|`$/g, ""),
      page: (cells[2] ?? "").replace(/^`|`$/g, ""),
      summary: (cells[3] ?? "").replace(/\\\|/g, "|"),
      updated: cells[4] ?? "",
    });
  }
  return rows;
}

function jobEnv(s: RegistryState, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI_API_V4_URL: `${s.apiUrl}/api/v4`,
    GITLAB_TOKEN: "test-token",
    KIT_MEMORY_GROUP: "slopkit",
    KIT_MEMORY_BACKEND: "layer",
    ...extra,
  };
  for (const key of [
    "GITLAB_HOST",
    "GITLAB_GROUP_ACCESS_TOKEN",
    "KIT_MEMORY_PROJECT",
    "KIT_MEMORY_LAYER_GROUPS",
    "KIT_MEMORY_TIERED_PROJECTS",
    "CI_PROJECT_NAMESPACE",
    "KIT_INDEXER_FORCE",
    "KIT_INDEXER_LSP",
    "GITHUB_TOKEN",
    "KIT_FORGE",
  ]) {
    delete env[key];
  }
  return env;
}

async function runEntry(
  s: RegistryState,
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  s.commitsBefore = remoteCommits(s);
  const result = await new Promise<{
    stdout: string;
    stderr: string;
    code: number | null;
  }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", path.join(REPO_ROOT, script), ...args],
      { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${script} did not exit in 25s: ${stderr}`));
    }, 25_000);
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
  s.commitsAfter = remoteCommits(s);
}

async function runMap(
  s: RegistryState,
  project: string,
  commit: string,
): Promise<void> {
  await runEntry(
    s,
    "src/cli/indexer-map.ts",
    [],
    jobEnv(s, {
      CI_PROJECT_PATH: project,
      CI_PROJECT_DIR: s.projectDir,
      CI_COMMIT_SHA: commit,
    }),
  );
  assert.equal(s.stderr, "", `map job stderr should be empty: ${s.stderr}`);
}

async function runBackfill(s: RegistryState, args: string[]): Promise<void> {
  await runEntry(
    s,
    "scripts/backfill-project-registry.ts",
    args,
    jobEnv(s, { CI_PROJECT_DIR: s.scratchDir }),
  );
}

async function withRegistry(s: RegistryState): Promise<{ markdown: string; rows: Row[] }> {
  const markdown = originShow(s, "shared/projects/index.md");
  return { markdown, rows: registryRows(markdown) };
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<RegistryState>;
  for (const server of current.servers ?? []) await server.close();
  if (typeof current.root === "string") {
    await rm(current.root, { recursive: true, force: true });
  }
});

Given(
  'a flat wiki that holds a hand-spaced row for {string} and an index page for {string}',
  async (ctx: Context, otherProject: string, mappedProject: string) => {
    const otherSlug = otherProject.replace(/\//g, "--");
    const handRow =
      `|\`${otherSlug}\`|  \`${otherProject}\`  | \`shared/projects/${otherSlug}/index.md\` |   A hand row   | 2026-10-01 |`;
    const registry = [
      "# Project knowledge bases",
      "",
      "| Slug | Project | Page | Summary | Updated |",
      "| --- | --- | --- | --- | --- |",
      handRow,
      "",
    ].join("\n");
    const s = await newWorkspace({
      pages: [
        {
          path: `shared/projects/${otherSlug}/index.md`,
          content: "# Other\n\nOther lead paragraph.\n",
        },
        {
          path: `shared/projects/${mappedProject.replace(/\//g, "--")}/index.md`,
          content:
            "---\ntitle: Agency\n---\n\n# Agency\n\nThe agency package: roles, relay, memory tools.\n\n## Later\nNot the lead.\n",
        },
      ],
      registry,
      projectFiles: true,
    });
    s.handRow = handRow;
    attach(ctx, s);
  },
);

When(
  'the map job runs for {string} at commit {string}',
  async (ctx: Context, project: string, commit: string) => {
    await runMap(state(ctx), project, commit);
  },
);

Then(
  'the registry page has a row for {string} with its page lead as summary and today\'s date',
  async (ctx: Context, project: string) => {
    const s = state(ctx);
    const slug = project.replace(/\//g, "--");
    const { rows } = await withRegistry(s);
    const row = rows.find((candidate) => candidate.slug === slug);
    assert.ok(row, `no slopkit--agency row in:\n${originShow(s, "shared/projects/index.md")}`);
    assert.equal(row.project, "slopkit/agency");
    assert.equal(row.page, "shared/projects/slopkit--agency/index.md");
    assert.equal(
      row.summary,
      "The agency package: roles, relay, memory tools.",
    );
    assert.equal(row.updated, s.today);
  },
);

Then(
  'the hand-spaced row for {string} is unchanged byte for byte',
  (ctx: Context, _project: string) => {
    const s = state(ctx);
    const markdown = originShow(s, "shared/projects/index.md");
    assert.ok(
      markdown.split("\n").includes(s.handRow),
      `hand-spaced row changed:\n${markdown}`,
    );
  },
);

Then("every page path in the registry opens in the wiki", async (ctx: Context) => {
  const s = state(ctx);
  const { rows } = await withRegistry(s);
  assert.ok(rows.length > 0, "the registry has rows");
  for (const row of rows) {
    assert.ok(originHas(s, row.page), `${row.page} does not open in the wiki`);
  }
});

Then("the map pages and the registry row landed in one commit", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.commitsAfter, s.commitsBefore + 1, "exactly one map commit");
  const changed = originChangedFiles(s);
  assert.ok(changed.includes("shared/projects/index.md"), "registry in the map commit");
  assert.ok(
    changed.includes("shared/projects/slopkit--agency/meta.md"),
    "meta.md in the map commit",
  );
  assert.ok(
    changed.some((file) => file.startsWith("shared/projects/slopkit--agency/code-map/")),
    `code-map pages in the map commit: ${changed.join(", ")}`,
  );
});

Then(
  "the registry header says the row is a discovery aid and the map run writes the table",
  (ctx: Context) => {
    const markdown = originShow(state(ctx), "shared/projects/index.md");
    assert.ok(markdown.includes("discovery aid"), "header calls the row a discovery aid");
    assert.ok(markdown.includes("map run writes the table"), "header names the map run");
    assert.ok(markdown.includes("page is the source"), "header calls the page the source");
    assert.ok(!markdown.includes("memory_project_list"), "no missing tool name");
    assert.ok(!markdown.includes("memory_read"), "no missing tool name");
  },
);

Given(
  'a flat wiki that has been mapped for {string} at commit {string} and then had that project\'s registry row removed',
  async (ctx: Context, project: string, commit: string) => {
    const slug = project.replace(/\//g, "--");
    const s = await newWorkspace({
      pages: [
        {
          path: `shared/projects/${slug}/index.md`,
          content: "# Agency\n\nAgency lead paragraph.\n",
        },
      ],
      projectFiles: true,
    });
    attach(ctx, s);
    await runMap(s, project, commit);
    assert.equal(s.exitCode, 0, `first map run failed: ${s.stdout}${s.stderr}`);
    await removeRow(s, slug);
  },
);

Then('the registry page has a row for {string}', async (ctx: Context, project: string) => {
  const s = state(ctx);
  const { rows } = await withRegistry(s);
  assert.ok(rows.some((row) => row.slug === project.replace(/\//g, "--")));
});

Then("the map job reports the row was restored in one commit", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, `exit should be 0: ${s.stderr}`);
  assert.equal(s.commitsAfter, s.commitsBefore + 1, "one restore commit");
  assert.ok(
    s.stdout.includes("registry updated, committed=true"),
    `map output should report the registry update: ${s.stdout}`,
  );
});

When(
  'the map job runs again for {string} at commit {string}',
  async (ctx: Context, project: string, commit: string) => {
    await runMap(state(ctx), project, commit);
  },
);

Then("the map job commits nothing and the wiki tree stays clean", async (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, `exit should be 0: ${s.stderr}`);
  assert.equal(s.commitsAfter, s.commitsBefore, "no commit on the unchanged run");
  assert.ok(
    !s.stdout.includes("committed=true"),
    `unchanged run should not claim a commit: ${s.stdout}`,
  );
  const { rows } = await withRegistry(s);
  assert.equal(rows.find((row) => row.slug === "slopkit--agency")?.updated, s.today);
});

Given('a flat wiki with no page for {string}', async (ctx: Context, _project: string) => {
  const s = await newWorkspace({ pages: [], projectFiles: true });
  attach(ctx, s);
});

Then(
  'the registry page has a row for {string} with an empty summary and today\'s date',
  async (ctx: Context, project: string) => {
    const s = state(ctx);
    const slug = project.replace(/\//g, "--");
    const { rows } = await withRegistry(s);
    const row = rows.find((candidate) => candidate.slug === slug);
    assert.ok(row, `no slopkit--fresh row in:\n${originShow(s, "shared/projects/index.md")}`);
    assert.equal(row.page, "shared/projects/slopkit--fresh/index.md");
    assert.equal(row.summary, "");
    assert.equal(row.updated, s.today);
  },
);

When(
  '{string} gets a page whose lead contains a pipe and a soft line break',
  async (ctx: Context, _project: string) => {
    await addPage(
      state(ctx),
      "shared/projects/slopkit--fresh/index.md",
      "# Fresh\n\nFresh project uses `a | b` and a story\nthat spans two lines.\n",
    );
  },
);

Then(
  'the registry page has a row for {string} whose summary is {string}',
  async (ctx: Context, project: string, summary: string) => {
    const s = state(ctx);
    const slug = project.replace(/\//g, "--");
    const markdown = originShow(s, "shared/projects/index.md");
    const { rows } = await withRegistry(s);
    const row = rows.find((candidate) => candidate.slug === slug);
    assert.ok(row, `no ${slug} row in:\n${markdown}`);
    assert.equal(row.summary, summary);
    const rowLine = markdown
      .split("\n")
      .find((line) => line.includes("`slopkit--fresh`")) ?? "";
    assert.ok(
      rowLine.includes("`a \\| b`"),
      `pipe in summary is escaped inside one row: ${rowLine}`,
    );
  },
);

Given(
  "a flat wiki with live pages, a dead page and a loose root file and a forge listing them",
  async (ctx: Context) => {
    const s = await newWorkspace({
      pages: [
        {
          path: "shared/projects/slopkit--agency/index.md",
          content: "# Agency\n\nAgency lead paragraph.\n",
          date: "2026-11-20",
        },
        {
          path: "shared/projects/slopkit--cram/index.md",
          content: "# Cram\n\nCram lead paragraph.\n",
          date: "2026-11-21",
        },
        {
          path: "shared/projects/slopkit--dev-agency--test-live/index.md",
          content: "# Live test\n\nA live test project lead.\n",
          date: "2026-11-22",
        },
        {
          path: "shared/projects/slopkit--dead/index.md",
          content: "# Dead\n\nNo forge project.\n",
          date: "2026-11-23",
        },
      ],
      extraFiles: [
        { path: "shared/projects/slopkit-rig.md", content: "loose\n", date: "2026-11-24" },
      ],
    });
    s.liveProjects = [
      "slopkit/agency",
      "slopkit/cram",
      "slopkit/dev-agency/test-live",
    ];
    attach(ctx, s);
  },
);

When("the registry backfill runs without --apply", async (ctx: Context) => {
  await runBackfill(state(ctx), []);
});

Then("the backfill names the pages it would write and the pages it skips", async (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, `exit should be 0: ${s.stderr}`);
  const lines = s.stdout.trim().split("\n");
  assert.ok(
    lines.some((line) => line.includes("would write slopkit--agency -> slopkit/agency")),
    `would-write line missing:\n${s.stdout}`,
  );
  assert.ok(
    lines.some((line) => line.includes("would write slopkit--cram -> slopkit/cram")),
    `would-write line missing:\n${s.stdout}`,
  );
  assert.ok(
    lines.some((line) =>
      line.includes("would write slopkit--dev-agency--test-live -> slopkit/dev-agency/test-live")
    ),
    `would-write line missing:\n${s.stdout}`,
  );
  assert.ok(
    lines.some((line) => line.includes("skip") && line.includes("slopkit--dead")),
    `dead page should be named:\n${s.stdout}`,
  );
  assert.ok(
    lines.some((line) => line.includes("slopkit-rig.md") && line.includes("loose")),
    `loose file should be named:\n${s.stdout}`,
  );
  const closing = lines.at(-1) ?? "";
  assert.ok(closing.includes("registered=3"), closing);
  assert.ok(closing.includes("skipped_dead=1"), closing);
  assert.ok(closing.includes("skipped_loose=1"), closing);
  assert.ok(closing.includes("dry-run=true"), closing);
  await ctx.expect(lines).toMatchSnapshot("backfill dry run report");
});

Then("the registry page does not exist in the wiki", (ctx: Context) => {
  assert.equal(originHas(state(ctx), "shared/projects/index.md"), false);
});

When("the registry backfill runs with --apply", async (ctx: Context) => {
  await runBackfill(state(ctx), ["--apply"]);
});

Then("the registry page has one row per live page whose path opens", async (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, `exit should be 0: ${s.stderr}\n${s.stdout}`);
  const { rows } = await withRegistry(s);
  assert.deepEqual(
    rows.map((row) => row.project).sort(),
    ["slopkit/agency", "slopkit/cram", "slopkit/dev-agency/test-live"],
  );
  for (const row of rows) {
    assert.ok(originHas(s, row.page), `${row.page} does not open in the wiki`);
    assert.equal(row.page, `shared/projects/${row.slug}/index.md`);
  }
  const agency = rows.find((row) => row.slug === "slopkit--agency");
  assert.equal(agency?.summary, "Agency lead paragraph.");
  assert.equal(agency?.updated, "2026-11-20");
  const cram = rows.find((row) => row.slug === "slopkit--cram");
  assert.equal(cram?.updated, "2026-11-21");
});

Then("the dead page and loose file are named as skipped", (ctx: Context) => {
  const s = state(ctx);
  const lines = s.stdout.trim().split("\n");
  assert.ok(
    lines.some((line) => line.includes("skip") && line.includes("slopkit--dead")),
    `dead page should be named:\n${s.stdout}`,
  );
  assert.ok(
    lines.some((line) => line.includes("slopkit-rig.md") && line.includes("loose")),
    `loose file should be named:\n${s.stdout}`,
  );
  const closing = lines.at(-1) ?? "";
  assert.ok(closing.includes("registered=3"), closing);
  assert.ok(closing.includes("committed=true"), closing);
});

Then("the backfill committed once", (ctx: Context) => {
  assert.equal(state(ctx).commitsAfter, state(ctx).commitsBefore + 1);
});

When("the registry backfill runs with --apply again", async (ctx: Context) => {
  await runBackfill(state(ctx), ["--apply"]);
});

Then("the backfill commits nothing and reports every row unchanged", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, `exit should be 0: ${s.stderr}`);
  assert.equal(s.commitsAfter, s.commitsBefore, "second apply commits nothing");
  const closing = s.stdout.trim().split("\n").at(-1) ?? "";
  assert.ok(closing.includes("registered=0"), closing);
  assert.ok(closing.includes("unchanged=3"), closing);
  assert.ok(closing.includes("committed=false"), closing);
});

Given(
  "a flat wiki with a page whose slug matches two live projects and a forge listing both",
  async (ctx: Context) => {
    const s = await newWorkspace({
      pages: [
        {
          path: "shared/projects/slopkit--agency/index.md",
          content: "# Agency\n\nAgency lead.\n",
        },
        {
          path: "shared/projects/slopkit--a--b/index.md",
          content: "# Ambiguous\n\nAmbiguous page.\n",
        },
      ],
    });
    s.liveProjects = ["slopkit/agency", "slopkit/a--b", "slopkit/a---b"];
    attach(ctx, s);
  },
);

Then("the backfill names the ambiguous slug with both candidates and registers no row for it", async (ctx: Context) => {
  const s = state(ctx);
  assert.notEqual(s.exitCode, 0, "an unresolved ambiguous slug makes the run non-zero");
  const lines = s.stdout.trim().split("\n");
  assert.ok(
    lines.some((line) =>
      line.includes("slopkit--a--b") &&
      line.includes("slopkit/a--b") &&
      line.includes("slopkit/a---b")
    ),
    `ambiguous line should name both candidates:\n${s.stdout}`,
  );
  const { rows } = await withRegistry(s);
  assert.deepEqual(rows.map((row) => row.project), ["slopkit/agency"]);
  const closing = lines.at(-1) ?? "";
  assert.ok(closing.includes("skipped_ambiguous=1"), closing);
});

Given(
  'a flat wiki with a live page for {string} and a forge listing that answers 500',
  async (ctx: Context, project: string) => {
    const slug = project.replace(/\//g, "--");
    const s = await newWorkspace({
      pages: [
        {
          path: `shared/projects/${slug}/index.md`,
          content: "# Agency\n\nAgency lead.\n",
        },
      ],
    });
    s.liveProjects = [project];
    s.listingStatus = 500;
    attach(ctx, s);
  },
);

Then("the backfill exits non-zero naming the listing error and registers nothing", (ctx: Context) => {
  const s = state(ctx);
  assert.notEqual(s.exitCode, 0, "listing failure exits non-zero");
  const output = `${s.stdout}\n${s.stderr}`;
  assert.ok(output.includes("list projects"), `names the listing call:\n${output}`);
  assert.ok(output.includes("500"), `names the status:\n${output}`);
  assert.ok(
    !output.includes("slopkit--agency"),
    `no page is reported as unknown:\n${output}`,
  );
  assert.equal(originHas(s, "shared/projects/index.md"), false);
  assert.equal(s.commitsAfter, s.commitsBefore, "no commit on a listing failure");
});
