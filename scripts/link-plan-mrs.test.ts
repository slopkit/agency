import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./link-plan-mrs.ts";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("link-plan-mrs backfill ownership guard", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("reports a plan whose target is already owned instead of linking it", async () => {
    dir = await mkdtemp(join(tmpdir(), "link-plan-"));
    await mkdir(join(dir, ".slopkit/specs/demo"), { recursive: true });
    await mkdir(join(dir, ".slopkit/plans/tasks/demo"), { recursive: true });
    await mkdir(join(dir, ".slopkit/plans/tasks/other"), { recursive: true });
    const ownedSpec = ".slopkit/specs/demo/SPEC.md";
    const ownedPlan = ".slopkit/plans/tasks/demo/plan.md";
    const otherPlan = ".slopkit/plans/tasks/other/plan.md";
    await writeFile(
      join(dir, ownedSpec),
      "---\ntitle: Demo\nmr_iid: 12\n---\n# Demo\n",
      "utf8",
    );
    await writeFile(
      join(dir, ownedPlan),
      "---\ntitle: Demo\nkind: task\n---\nPlan.\n",
      "utf8",
    );
    await writeFile(
      join(dir, otherPlan),
      "---\ntitle: Other\nkind: task\n---\nPlan.\n",
      "utf8",
    );

    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("source_branch=plan%2Fdemo")) {
        return json([{
          iid: 12,
          title: "Demo",
          source_branch: "plan/demo",
          state: "opened",
        }]);
      }
      if (url.includes("source_branch=plan%2Fother")) {
        return json([{
          iid: 13,
          title: "Other",
          source_branch: "plan/other",
          state: "opened",
        }]);
      }
      return json([]);
    };
    const lines: string[] = [];
    const log = (...args: unknown[]) => lines.push(args.join(" "));
    const code = await main({
      argv: ["--apply"],
      env: {
        CI_PROJECT_ID: "102",
        GITLAB_TOKEN: "token",
        GITLAB_HOST: "gitlab.example",
      },
      root: dir,
      fetchImpl,
      log,
      logError: log,
    });

    expect(code).toBe(1);
    expect(lines.some((line) => line.startsWith("owned"))).toBe(true);
    expect(lines.at(-1)).toContain("owned=1");
    expect(lines.at(-1)).toContain("linked=1");
    expect(await readFile(join(dir, ownedPlan), "utf8")).not.toContain("mr_iid");
    expect(await readFile(join(dir, otherPlan), "utf8")).toContain("mr_iid: 13");
    expect(await readFile(join(dir, ownedSpec), "utf8")).toContain("mr_iid: 12");
  });

  it("records each link so a second plan matching the same MR is reported owned", async () => {
    dir = await mkdtemp(join(tmpdir(), "link-plan-two-"));
    await mkdir(join(dir, ".slopkit/specs/demo"), { recursive: true });
    await mkdir(join(dir, ".slopkit/plans/tasks/demo"), { recursive: true });
    const specPath = ".slopkit/specs/demo/SPEC.md";
    const planPath = ".slopkit/plans/tasks/demo/plan.md";
    await writeFile(
      join(dir, specPath),
      "---\ntitle: Demo\n---\n# Demo\n",
      "utf8",
    );
    await writeFile(
      join(dir, planPath),
      "---\ntitle: Demo\nkind: task\n---\nPlan.\n",
      "utf8",
    );
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("source_branch=plan%2Fdemo")) {
        return json([{
          iid: 12,
          title: "Demo",
          source_branch: "plan/demo",
          state: "opened",
        }]);
      }
      return json([]);
    };
    const lines: string[] = [];
    const log = (...args: unknown[]) => lines.push(args.join(" "));
    const code = await main({
      argv: ["--apply"],
      env: {
        CI_PROJECT_ID: "102",
        GITLAB_TOKEN: "token",
        GITLAB_HOST: "gitlab.example",
      },
      root: dir,
      fetchImpl,
      log,
      logError: log,
    });
    expect(code).toBe(1);
    expect(lines.at(-1)).toContain("linked=1");
    expect(lines.at(-1)).toContain("owned=1");
    expect(lines.some((line) =>
      line.startsWith("owned") && line.includes(planPath)
    )).toBe(true);
    const contents = await Promise.all([
      readFile(join(dir, specPath), "utf8"),
      readFile(join(dir, planPath), "utf8"),
    ]);
    expect(contents.filter((content) => content.includes("mr_iid: 12")))
      .toHaveLength(1);
  });
});
