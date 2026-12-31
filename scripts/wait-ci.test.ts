import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = new URL("./wait-ci.sh", import.meta.url).pathname;

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A `glab` that knows one finished pipeline. Like GitLab it gives at most
 * `per_page` jobs (20 unless asked, 100 at most), and like `glab` it prints one
 * array per page with `--paginate`.
 */
function fakeGlab(pipeline: { id: number; status: string; jobs: number; failed: number }): string {
  return `#!${process.execPath}
const args = process.argv.slice(2);
const url = new URL(args.findLast((arg) => arg.startsWith("projects/")), "https://gitlab.example/");
const jobs = Array.from({ length: ${pipeline.jobs} }, (_, i) => ({
  id: i + 1,
  name: "job-" + (i + 1),
  status: i + 1 === ${pipeline.failed} ? "failed" : "success",
}));
const print = (value) => process.stdout.write(JSON.stringify(value));
if (url.pathname.endsWith("/pipelines")) print([{ id: ${pipeline.id} }]);
else if (url.pathname.endsWith("/pipelines/${pipeline.id}")) print({ status: "${pipeline.status}" });
else if (url.pathname.endsWith("/trace")) process.stdout.write("log of " + url.pathname.split("/").at(-2));
else if (url.pathname.endsWith("/jobs")) {
  const size = Math.min(Number(url.searchParams.get("per_page") ?? 20), 100);
  const pages = args.includes("--paginate") ? Math.ceil(jobs.length / size) : 1;
  for (let page = 0; page < pages; page++) print(jobs.slice(page * size, (page + 1) * size));
} else process.exit(1);
`;
}

function run(pipeline: Parameters<typeof fakeGlab>[0]): { code: number; output: string } {
  const root = mkdtempSync(join(tmpdir(), "wait-ci-"));
  created.push(root, `/tmp/ci-logs-${pipeline.id}`);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "one");
  git("remote", "add", "origin", "https://gitlab.example/group/project.git");
  const glab = join(root, "glab");
  writeFileSync(glab, fakeGlab(pipeline));
  chmodSync(glab, 0o755);
  try {
    const output = execFileSync("bash", [SCRIPT], {
      cwd: root,
      env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
      encoding: "utf8",
    });
    return { code: 0, output };
  } catch (error) {
    const failed = error as { status: number; stdout: string };
    return { code: failed.status, output: failed.stdout };
  }
}

describe("wait-ci.sh", () => {
  it("lists every job of a large pipeline and saves the failed job's log", () => {
    const id = 900_000_000 + process.pid;
    const { code, output } = run({ id, status: "failed", jobs: 122, failed: 121 });
    expect(code).toBe(1);
    expect(output).toContain("Summary: 122 jobs");
    const log = `/tmp/ci-logs-${id}/job-121.log`;
    expect(output).toContain(`cat ${log}`);
    expect(existsSync(log) && readFileSync(log, "utf8")).toBe("log of 121");
  });
});
