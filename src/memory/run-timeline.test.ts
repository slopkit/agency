import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appendRoleTimeline } from "./append-timeline.ts";
import type { RunGit } from "./repo.ts";
import { recordRunTimeline, resetRunTimeline } from "./run-timeline.ts";

beforeEach(() => {
  resetRunTimeline();
});

describe("recordRunTimeline", () => {
  it("appends once per role and commit, even though the finish seam fires twice", async () => {
    const append = vi.fn(async () => {});

    expect(
      await recordRunTimeline({ role: "developer", commitSha: "abc1234", append }),
    ).toBe(true);
    expect(
      await recordRunTimeline({ role: "developer", commitSha: "abc1234", append }),
    ).toBe(false);
    expect(append).toHaveBeenCalledTimes(1);

    // A new commit in the same session, or another role on the same commit,
    // is a different run and gets its own entry.
    expect(
      await recordRunTimeline({ role: "developer", commitSha: "def5678", append }),
    ).toBe(true);
    expect(
      await recordRunTimeline({ role: "reviewer", commitSha: "abc1234", append }),
    ).toBe(true);
    expect(append).toHaveBeenCalledTimes(3);
  });

  it("writes exactly one timeline entry for a repeated finish", async () => {
    const root = await mkdtemp(join(tmpdir(), "kit-run-timeline-"));
    const mem = join(root, ".kit-memory");
    await mkdir(join(mem, ".git"), { recursive: true });
    await mkdir(join(mem, "roles/developer"), { recursive: true });
    await writeFile(join(mem, "roles/developer/timeline.md"), "# Timeline\n\n");

    const runGit: RunGit = async (args) => {
      if (args[0] === "rev-parse") {
        return { code: 0, stdout: "abcdef1234567890\n", stderr: "" };
      }
      if (args[0] === "log") {
        return { code: 0, stdout: "Implement auth\n", stderr: "" };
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

    // Same seam as production: the real writer, with git/HTTP stubbed.
    const append: typeof appendRoleTimeline = (opts) =>
      appendRoleTimeline({ ...opts, runGit, fetchFn: fetchFn as typeof fetch });
    const env = {
      GITLAB_GROUP_ACCESS_TOKEN: "tok",
      CI_PROJECT_NAMESPACE: "dev-agency",
      CI_PROJECT_DIR: root,
      CI_PROJECT_PATH: "dev-agency/foo",
      CI_MERGE_REQUEST_IID: "12",
      CI_PROJECT_URL: "https://gitlab.example/dev-agency/foo",
      CI_API_V4_URL: "https://gitlab.example/api/v4",
    };

    expect(
      await recordRunTimeline({
        role: "developer",
        commitSha: "abcdef1",
        env,
        append,
      }),
    ).toBe(true);
    expect(
      await recordRunTimeline({
        role: "developer",
        commitSha: "abcdef1",
        env,
        append,
      }),
    ).toBe(false);

    const body = await readFile(join(mem, "roles/developer/timeline.md"), "utf8");
    expect(body.match(/^- \*\*/gm) ?? []).toHaveLength(1);
    expect(body).toContain("`abcdef1`");
  });

  it("logs a failed wiki push and swallows it", async () => {
    const log = vi.fn();
    const append = vi.fn(async () => {
      throw new Error("push rejected");
    });

    await expect(
      recordRunTimeline({
        role: "reviewer",
        commitSha: "abc1234",
        append,
        log,
      }),
    ).resolves.toBe(false);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("reviewer:abc1234"),
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining("push rejected"));
  });

  it("skips the steward until its wiki push rights land", async () => {
    const append = vi.fn(async () => {});

    expect(
      await recordRunTimeline({ role: "steward", commitSha: "abc1234", append }),
    ).toBe(false);
    expect(append).not.toHaveBeenCalled();
  });
});
