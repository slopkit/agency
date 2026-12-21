/**
 * Flue-free `retypeMr` body.
 *
 * A spec and a task are the same artifact at different sizes: a spec will be
 * split into plans, a task *is* the plan. Retyping moves an MR between them in
 * place — same branch, same history — instead of closing one and opening
 * another, which is how a "small" change ends up as two MRs and a merge gate it
 * never needed.
 *
 * Downgrade (scaffolder, spec → task): a spec that turned out trivial stops
 * before the merge-and-split and becomes the implementation MR. Status stays
 * `draft`, so the planner still plans it.
 *
 * Escalate (planner/developer, task → spec): a task that turned out bigger than
 * its description goes back to the scaffolder to size and split.
 */
import { readFile, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import {
  KIT,
  STATUS,
  isStatusLabel,
  parseMrStatus,
} from "../../gitlab/labels.ts";
import { undraftTitle } from "../../gitlab/client.ts";
import {
  addFrontmatterKey,
  removeFrontmatterKey,
} from "../../sync/frontmatter.ts";
import { collectPushItems } from "../../sync/push.ts";
import { assertAllowed } from "./acl.ts";
import { projectRoot } from "./project-root.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";

export type RetypeInput = {
  kind: "spec" | "task";
  title?: string;
  description?: string;
};

export type RetypeOutput = {
  retyped: boolean;
  reason: string;
  kind: "spec" | "task";
  labels: string[];
  /** The merge request's page. */
  webUrl?: string;
};

const KIND_LABELS: string[] = [KIT.spec, KIT.epic, KIT.task];

type LinkMove = {
  filePath: string;
  absolute: string;
  content: string;
};

function specSlug(relPath: string): string | null {
  const prefix = ".slopkit/specs/";
  if (!relPath.startsWith(prefix)) return null;
  const rest = relPath.slice(prefix.length).split("/");
  return rest.length === 2 ? rest[0]! : null;
}

/**
 * A downgraded spec brief must stop claiming the merge request before the
 * planner writes the task plan that owns it. Move `mr_iid` off every brief
 * that still claims this MR, and onto an existing task plan for the same slug.
 * When no task plan exists yet, only the brief link is dropped; the planner
 * instruction writes `mr_iid` onto the task plan it creates.
 */
async function planLinkMoves(
  root: string,
  mrIid: number,
): Promise<{ moves: LinkMove[]; slugs: string[] }> {
  const { items } = await collectPushItems(root);
  const byPath = new Map(
    items.map((item) => [
      relative(root, item.path).replaceAll("\\", "/"),
      item,
    ]),
  );
  const moves: LinkMove[] = [];
  const slugs = new Set<string>();

  for (const [relPath, item] of byPath) {
    if (item.frontmatter.mr_iid !== mrIid) continue;
    const slug = specSlug(relPath);
    if (!slug) continue;
    const raw = await readFile(item.path, "utf8");
    const next = removeFrontmatterKey(raw, "mr_iid");
    if (next === raw) continue;
    moves.push({ filePath: relPath, absolute: item.path, content: next });
    slugs.add(slug);
  }

  for (const slug of slugs) {
    const planPath = `.slopkit/plans/tasks/${slug}/plan.md`;
    const plan = byPath.get(planPath);
    if (!plan || plan.frontmatter.mr_iid !== undefined) continue;
    const raw = await readFile(plan.path, "utf8");
    const next = addFrontmatterKey(raw, "mr_iid", mrIid);
    if (next === raw) continue;
    moves.push({ filePath: planPath, absolute: plan.path, content: next });
  }

  return { moves, slugs: [...slugs] };
}

export async function retypeMr(
  ctx: ToolContext,
  data: RetypeInput,
  step: StepRunner,
): Promise<RetypeOutput> {
  assertAllowed(ctx, "mr.retype");
  const mrIid = ctx.mrIid;
  if (!mrIid) throw new Error("No merge request iid in context");
  const mr = await ctx.forge.getChange(mrIid);
  const status = parseMrStatus(mr.labels);
  if (!status) {
    throw new Error("MR has no recognizable status::* label");
  }
  const target = data.kind === "spec" ? KIT.spec : KIT.task;
  if (mr.labels.includes(target)) {
    return {
      retyped: false,
      reason: "already_that_kind",
      kind: data.kind,
      labels: mr.labels,
      ...(mr.url ? { webUrl: mr.url } : {}),
    };
  }
  const escalation = data.kind === "spec";
  if (!escalation && status !== STATUS.draft) {
    throw new Error(
      `only a draft spec can become a task; this MR is ${status}`,
    );
  }

  const nextStatus = escalation ? STATUS.draft : status;
  const nextLabels = mr.labels
    .filter((label) => !KIND_LABELS.includes(label))
    .filter((label) => !isStatusLabel(label))
    .concat([target, nextStatus]);
  const stripped = undraftTitle(mr.title);
  const title = data.title?.trim() || stripped;

  const root = projectRoot();
  const link = !escalation
    ? await planLinkMoves(root, mrIid)
    : { moves: [], slugs: [] };
  const linkMoves = link.moves;

  await step.do("retype", async () => {
    // Labels first, then draft/title: the combined PUT leaves `Draft:` titles
    // in place. The second write carries no kit/status delta, so it cannot
    // trigger a second dispatch.
    await ctx.forge.updateChange(mrIid, {
      labels: nextLabels,
    });
    await ctx.forge.updateChange(mrIid, {
      draft: true,
      title: `Draft: ${title}`,
      ...(data.description !== undefined
        ? { description: data.description }
        : {}),
    });
    if (linkMoves.length > 0) {
      await ctx.forge.commitFiles({
        branch: mr.sourceBranch,
        commitMessage: `plan: move ${
          link.slugs.join(", ")
        } link to !${mrIid}`,
        actions: linkMoves.map((move) => ({
          action: "update" as const,
          filePath: move.filePath,
          content: move.content,
        })),
      });
      for (const move of linkMoves) {
        await writeFile(move.absolute, move.content, "utf8");
      }
    }
    return null;
  });

  return {
    retyped: true,
    reason: escalation ? "escalated" : "downgraded",
    kind: data.kind,
    labels: nextLabels,
    ...(mr.url ? { webUrl: mr.url } : {}),
  };
}
