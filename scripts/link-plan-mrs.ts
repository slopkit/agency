#!/usr/bin/env node
/**
 * One-time backfill: record each plan's own merge request in its frontmatter.
 *
 *   node --experimental-strip-types scripts/link-plan-mrs.ts            # dry run
 *   node --experimental-strip-types scripts/link-plan-mrs.ts --apply
 *
 * Needs a GitLab token that can read merge requests, and the project id
 * (`CI_PROJECT_ID` or `--project`). Dry run is the default: it prints the same
 * report without touching a file.
 *
 * Matching is exact — branch first, title as confirmation — and anything it
 * cannot match is reported, never guessed. The last line is a count summary so
 * a CI run proves what it did:
 *
 *   linked=29 branch_only=3 unchanged=35 unmatched=3 ambiguous=0 failed=0
 *
 * A plan whose branch lookup fails (GitLab answered 500) is reported as
 * `failed` and the rest still run.
 *
 * Exit codes: 0 when every plan is linked or already linked, 1 when some plan
 * could not be matched or its lookup failed, 2 when the command line is wrong or
 * GitLab is unreachable.
 */
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { createGitLabClient } from "../src/gitlab/client.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import {
  matchPlan,
  planBranches,
  type CandidateMr,
  type PlanKind,
} from "../src/sync/link-plan.ts";
import { addFrontmatterKey } from "../src/sync/frontmatter.ts";
import { collectPushItems } from "../src/sync/push.ts";

type Options = { apply: boolean; projectId: string };

function parseArgs(argv: string[]): Options | { error: string } {
  let apply = false;
  let projectId = (process.env.CI_PROJECT_ID || "").trim();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else if (arg === "--project") projectId = (argv[++i] ?? "").trim();
    else if (arg.startsWith("--project=")) {
      projectId = arg.slice("--project=".length).trim();
    } else return { error: `unknown argument: ${arg}` };
  }
  if (!projectId) {
    return { error: "no project id: pass --project <id> or set CI_PROJECT_ID" };
  }
  return { apply, projectId };
}

/** `.slopkit/plans/tasks/<slug>/plan.md` → task / slug. */
function planIdentity(path: string): { kind: PlanKind; slug: string } | null {
  const parts = path.split("/");
  const file = parts.pop() ?? "";
  const slug = parts.pop() ?? "";
  const group = parts.pop() ?? "";
  if (path.startsWith(".slopkit/specs/")) {
    return file === "SPEC.md" ? { kind: "spec", slug } : null;
  }
  if (group === "epics") return { kind: "epic", slug };
  if (group === "tasks") return { kind: "task", slug };
  if (group === "milestones") return { kind: "milestone", slug };
  return null;
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if ("error" in parsed) {
    console.error(`link-plan-mrs: ${parsed.error}`);
    return 2;
  }
  const { apply, projectId } = parsed;

  const token = gitlabToken(process.env);
  if (!token) {
    console.error("link-plan-mrs: no GITLAB_TOKEN in the environment");
    return 2;
  }
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(process.env),
    projectId,
    token,
  });

  const root = process.env.CI_PROJECT_DIR || process.cwd();
  const { items: collected } = await collectPushItems(root);
  const items = collected.map((item) => ({
    ...item,
    path: isAbsolute(item.path) ? relative(root, item.path) : item.path,
  }));

  let linked = 0;
  let branchOnly = 0;
  let unchanged = 0;
  const unmatched: string[] = [];
  const ambiguous: string[] = [];
  const failed: string[] = [];

  for (const item of items) {
    const identity = planIdentity(item.path);
    if (!identity) continue;
    if (typeof item.frontmatter.mr_iid === "number") {
      unchanged++;
      continue;
    }

    const candidates = planBranches(identity.kind, identity.slug);

    const found: CandidateMr[] = [];
    let lookupError: string | null = null;
    for (const branch of candidates) {
      try {
        const mrs = await gitlab.listMergeRequestsBySourceBranch(branch);
        found.push(...mrs.map((mr) => ({
          iid: mr.iid,
          title: mr.title,
          source_branch: mr.source_branch,
          state: mr.state,
        })));
      } catch (error) {
        // One flaky lookup must not cost the other forty links: record it and
        // let the summary and the exit code carry the loss.
        lookupError = `list MRs for branch ${branch}: ${String(error)}`;
        break;
      }
    }
    if (lookupError) {
      failed.push(`${item.path}  (${lookupError})`);
      console.log(`failed     ${item.path}  (${lookupError})`);
      continue;
    }

    const match = matchPlan(
      {
        path: item.path,
        slug: identity.slug,
        kind: identity.kind,
        title: typeof item.frontmatter.title === "string"
          ? item.frontmatter.title
          : undefined,
      },
      found,
    );

    if (match.kind === "unmatched") {
      unmatched.push(item.path);
      console.log(`unmatched  ${item.path}  (${match.branches.join(", ")})`);
      continue;
    }
    if (match.kind === "ambiguous") {
      ambiguous.push(item.path);
      console.log(
        `ambiguous  ${item.path}  (${match.iids.map((i) => `!${i}`).join(", ")})`,
      );
      continue;
    }

    linked++;
    if (!match.confirmedByTitle) branchOnly++;
    console.log(
      `${match.confirmedByTitle ? "linked    " : "branch-only"} ${item.path} → !${match.mrIid}` +
        ` (${match.branch})`,
    );

    if (!apply) continue;
    // `collectPushItems` walks a root, so it hands back absolute paths; a
    // relative one would double the root if we always joined.
    const absolute = isAbsolute(item.path)
      ? item.path
      : join(root, item.path);
    const md = await readFile(absolute, "utf8");
    await writeFile(
      absolute,
      addFrontmatterKey(md, "mr_iid", match.mrIid),
      "utf8",
    );
  }

  console.log(
    `\nlinked=${linked} branch_only=${branchOnly} unchanged=${unchanged} ` +
      `unmatched=${unmatched.length} ambiguous=${ambiguous.length}` +
      ` failed=${failed.length}` +
      (apply ? "" : " (dry run: pass --apply to write)"),
  );
  return unmatched.length + ambiguous.length + failed.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`link-plan-mrs: ${String(error)}`);
      process.exit(2);
    },
  );
}
