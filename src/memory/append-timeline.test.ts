import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { appendRoleTimeline } from "./append-timeline.ts";
import type { RunGit } from "./repo.ts";

describe("appendRoleTimeline", () => {
  it("appends a formatted entry and commits", async () => {
    const root = await mkdtemp(join(tmpdir(), "kit-tl-"));
    const mem = join(root, ".kit-memory");
    await mkdir(join(mem, ".git"), { recursive: true });
    await mkdir(join(mem, "roles/developer"), { recursive: true });
    await writeFile(join(mem, "roles/developer/timeline.md"), "# Timeline\n\n");

    const commits: string[] = [];
    const commitCommands: string[][] = [];
    const runGit: RunGit = async (args, _cwd) => {
      if (args.includes("commit")) commitCommands.push(args);
      if (args[0] === "rev-parse") {
        return { code: 0, stdout: "abcdef1234567890\n", stderr: "" };
      }
      if (args[0] === "log") {
        return { code: 0, stdout: "Implement auth\n", stderr: "" };
      }
      if (args.includes("commit")) {
        commits.push(args[args.length - 1] || "");
      }
      if (args[0] === "status") {
        return { code: 0, stdout: " M roles/developer/timeline.md\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };

    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes("/projects/")) {
        return new Response(
          JSON.stringify({
            id: 9,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo: "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 200 },
        );
      }
      return new Response("no", { status: 404 });
    });

    await appendRoleTimeline({
      role: "developer",
      summary: { jobSuccess: true, pushedCommits: 2 },
      env: {
        GITLAB_GROUP_ACCESS_TOKEN: "tok",
        CI_PROJECT_NAMESPACE: "dev-agency",
        CI_PROJECT_DIR: root,
        CI_PROJECT_PATH: "dev-agency/foo",
        CI_MERGE_REQUEST_IID: "12",
        CI_PROJECT_URL: "https://gitlab.example/dev-agency/foo",
        CI_API_V4_URL: "https://gitlab.example/api/v4",
      },
      runGit,
      fetchFn: fetchFn as typeof fetch,
    });

    const body = await readFile(
      join(mem, "roles/developer/timeline.md"),
      "utf8",
    );
    expect(body).toContain("**");
    expect(body).toContain("`dev-agency/foo`");
    expect(body).toContain("!12");
    expect(body).toContain("`abcdef1`");
    expect(body).toContain("Implement auth");
    expect(body).toContain("pushed 2 commits");
    expect(body).toContain("job success");
    expect(commits.length).toBeGreaterThan(0);
    // The timeline commit is authored by the role that owns the entry.
    const timelineCommit = commitCommands[commitCommands.length - 1] ?? [];
    expect(timelineCommit).toContain("user.name=bot-developer");
    expect(timelineCommit).toContain("user.email=bot-developer@slopkit.dev");
  });
});
