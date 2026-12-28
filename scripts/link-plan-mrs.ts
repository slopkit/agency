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
 *   linked=29 branch_only=3 unchanged=35 unmatched=3 ambiguous=0 owned=0 failed=0
 *
 * A plan whose branch lookup fails (GitLab answered 500) is reported as
 * `failed` and the rest still run. A match whose target merge request is
 * already claimed by another mirror file in the tree is reported as `owned`
 * and not linked: one merge request has one owning mirror file.
 *
 * Exit codes: 0 when every plan is linked or already linked, 1 when some plan
 * could not be matched, its target was already owned, or its lookup failed, 2
 * when the command line is wrong or GitLab is unreachable.
 */
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { errorMessage } from "../src/errors.ts";
import { createGitLabClient } from "../src/gitlab/client.ts";
import { gitLabForge } from "../src/forge/gitlab.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import {
  matchPlan,
  planBranches,
  type CandidateMr,
  type PlanKind,
} from "../src/sync/link-plan.ts";
import { addFrontmatterKey } from "../src/sync/frontmatter.ts";
import { otherClaimants } from "../src/sync/ownership.ts";
import { collectPushItems } from "../src/sync/push.ts";

type Options = { apply: boolean; projectId: string };

function parseArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): Options | { error: string } {
  let apply = false;
  let projectId = (env.CI_PROJECT_ID || "").trim();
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

export type LinkPlanMainOptions = {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  root?: string;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
};

export async function main(options: LinkPlanMainOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;
  const parsed = parseArgs(options.argv ?? process.argv.slice(2), env);
  if ("error" in parsed) {
    logError(`link-plan-mrs: ${parsed.error}`);
    return 2;
  }
  const { apply, projectId } = parsed;

  const token = gitlabToken(env);
  if (!token) {
    logError("link-plan-mrs: no GITLAB_TOKEN in the environment");
    return 2;
  }
  const forge = gitLabForge(createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId,
    token,
    ...(options.fetchImpl ? { fetchFn: options.fetchImpl } : {}),
  }));

  const root = options.root ?? env.CI_PROJECT_DIR ?? process.cwd();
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
  const owned: string[] = [];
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
        const changes = await forge.listChangesBySourceBranch(branch);
        found.push(...changes.map((mr) => ({
          iid: mr.number,
          title: mr.title,
          source_branch: mr.sourceBranch,
          state: mr.state,
        })));
      } catch (error) {
        // One flaky lookup must not cost the other forty links: record it and
        // let the summary and the exit code carry the loss.
        lookupError = `list MRs for branch ${branch}: ${errorMessage(error)}`;
        break;
      }
    }
    if (lookupError) {
      failed.push(`${item.path}  (${lookupError})`);
      log(`failed     ${item.path}  (${lookupError})`);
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
      log(`unmatched  ${item.path}  (${match.branches.join(", ")})`);
      continue;
    }
    if (match.kind === "ambiguous") {
      ambiguous.push(item.path);
      log(
        `ambiguous  ${item.path}  (${match.iids.map((i) => `!${i}`).join(", ")})`,
      );
      continue;
    }

    const owners = otherClaimants(
      items,
      { kind: "mr", iid: match.mrIid },
      item.path,
    );
    if (owners.length > 0) {
      owned.push(item.path);
      log(
        `owned      ${item.path} → !${match.mrIid} (already claimed by ${
          owners.join(", ")
        })`,
      );
      continue;
    }

    // Record the claim as it is decided, in dry run too, so a later plan
    // matching the same target sees this one as its owner.
    item.frontmatter.mr_iid = match.mrIid;
    linked++;
    if (!match.confirmedByTitle) branchOnly++;
    log(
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

  log(
    `\nlinked=${linked} branch_only=${branchOnly} unchanged=${unchanged} ` +
      `unmatched=${unmatched.length} ambiguous=${ambiguous.length}` +
      ` owned=${owned.length} failed=${failed.length}` +
      (apply ? "" : " (dry run: pass --apply to write)"),
  );
  const unresolved = unmatched.length + ambiguous.length + owned.length +
    failed.length;
  return unresolved === 0 ? 0 : 1;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`link-plan-mrs: ${errorMessage(error)}`);
      process.exit(2);
    },
  );
}
