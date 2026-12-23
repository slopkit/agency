/**
 * GitLab webhook payloads as forge events.
 *
 * Each field is read the way the relay read it straight from the payload
 * before this module existed, fallbacks included, so the relay's decisions do
 * not move. The push and label helpers in `../relay/gitlab-payload.ts` are
 * that reading already; this module uses them rather than repeating them.
 */
import {
  labelDelta,
  labelsFrom,
  labelTitles,
  pushCheckoutSha,
  pushDeletedBranch,
  pushPreviousSha,
} from "../relay/gitlab-payload.ts";
import { pipelineMrIid } from "../relay/pipeline-wake.ts";
import type {
  EventActor,
  EventChange,
  EventRepo,
  ForgeEvent,
} from "./events.ts";
import type { ChangeState } from "./types.ts";

type Obj = Record<string, unknown>;

function record(value: unknown): Obj | undefined {
  return value && typeof value === "object" ? value as Obj : undefined;
}

const STATES: Record<string, ChangeState> = {
  opened: "open",
  closed: "closed",
  merged: "merged",
  locked: "locked",
};

/** GitLab's MR state word as the forge's; "" for none or an unknown word. */
export function gitLabState(value: unknown): ChangeState | "" {
  return STATES[String(value ?? "")] ?? "";
}

/** The project block, with its default branch as the payload gave it. */
export function repoFromGitLab(event: Obj): EventRepo | null {
  const project = record(event.project) as
    | {
      id?: number | string;
      default_branch?: string;
      path_with_namespace?: string;
      namespace?: string | { full_path?: string; path?: string };
    }
    | undefined;
  if (!project?.id) return null;
  const path = project.path_with_namespace?.trim() || undefined;
  let namespace: string | undefined;
  if (typeof project.namespace === "string" && project.namespace.trim()) {
    namespace = project.namespace.trim();
  } else if (project.namespace && typeof project.namespace === "object") {
    namespace = project.namespace.full_path?.trim() ||
      project.namespace.path?.trim() || undefined;
  } else if (path?.includes("/")) {
    namespace = path.slice(0, path.lastIndexOf("/"));
  }
  return {
    id: String(project.id),
    ...(project.default_branch ? { defaultBranch: project.default_branch } : {}),
    ...(path ? { path } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

function actorOf(value: unknown): EventActor | undefined {
  const user = record(value);
  if (!user) return undefined;
  const id = user.id as number | string | undefined;
  const username = typeof user.username === "string" ? user.username : undefined;
  return {
    ...(id !== undefined ? { id } : {}),
    ...(username !== undefined ? { username } : {}),
  };
}

/**
 * The MR a note hangs off. Title falls back to the note's own attributes and
 * the URL to `url`, as the note path read them.
 */
function noteChange(mr: Obj, attrs: Obj): EventChange {
  const url = String(mr.web_url ?? mr.url ?? "").trim();
  return {
    number: Number(mr.iid),
    id: Number(mr.id ?? 0),
    title: String(mr.title ?? attrs.title ?? ""),
    state: gitLabState(mr.state),
    labels: labelsFrom(mr),
    ...(url ? { url } : {}),
  };
}

/**
 * The MR an MR event is about. Labels come from the attributes, else from the
 * event's top-level list; the URL from the attributes, else the top-level
 * `merge_request` block.
 */
function mrEventChange(event: Obj, attrs: Obj): EventChange {
  const attrLabels = labelsFrom(attrs);
  const mr = record(event.merge_request);
  const url = String(
    attrs.url ?? mr?.web_url ?? mr?.url ?? attrs.web_url ?? "",
  ).trim();
  const target = String(attrs.target_branch ?? "").trim();
  const source = String(attrs.source_branch ?? "").trim();
  const author = actorOf(mr?.author);
  return {
    number: Number(attrs.iid),
    id: Number(attrs.id ?? 0),
    title: String(attrs.title ?? ""),
    state: gitLabState(attrs.state),
    labels: attrLabels.length > 0 ? attrLabels : labelTitles(event.labels),
    ...(url ? { url } : {}),
    ...(target ? { targetBranch: target } : {}),
    ...(source ? { sourceBranch: source } : {}),
    ...(attrs.merged_at !== undefined
      ? { mergedAt: attrs.merged_at as string | null }
      : {}),
    ...(author ? { author } : {}),
  };
}

/** One GitLab webhook body as a forge event. */
export function gitLabEvent(event: Obj): ForgeEvent {
  const hostKind = String(event.object_kind ?? "?");
  const repo = repoFromGitLab(event);
  const actor = actorOf(event.user);
  const base = { hostKind, repo, ...(actor ? { actor } : {}) };
  const attrs = record(event.object_attributes);

  if (hostKind === "push") {
    return {
      ...base,
      kind: "push",
      ref: String(event.ref ?? ""),
      sha: pushCheckoutSha(event),
      previousSha: pushPreviousSha(event),
      deleted: pushDeletedBranch(event),
    };
  }

  if (hostKind === "merge_request" && attrs) {
    return {
      ...base,
      kind: "change",
      action: String(attrs.action ?? ""),
      change: mrEventChange(event, attrs),
      labelDelta: labelDelta(event),
    };
  }

  if (hostKind === "note" && attrs) {
    const mr = record(event.merge_request);
    const issue = record(event.issue);
    const id = typeof attrs.id === "number"
      ? attrs.id
      : Number(attrs.id) || undefined;
    return {
      ...base,
      kind: "note",
      note: {
        ...(id !== undefined ? { id } : {}),
        body: String(attrs.note ?? attrs.description ?? ""),
        system: attrs.system === true,
      },
      ...(mr ? { change: noteChange(mr, attrs) } : {}),
      ...(issue ? { issueNumber: Number(issue.iid ?? 0) } : {}),
    };
  }

  if (hostKind === "pipeline" && attrs) {
    const changeAuthor = actorOf(record(event.merge_request)?.author);
    return {
      ...base,
      kind: "ci",
      runId: Number(attrs.pipeline_id ?? attrs.id ?? 0),
      status: String(attrs.status ?? ""),
      ref: String(event.ref ?? attrs.ref ?? "").trim(),
      url: String(attrs.url ?? "").trim(),
      changeNumber: pipelineMrIid(event),
      ...(changeAuthor ? { changeAuthor } : {}),
    };
  }

  if (hostKind === "issue" && attrs) {
    return {
      ...base,
      kind: "issue",
      action: String(attrs.action ?? ""),
      number: Number(attrs.iid ?? 0),
    };
  }

  return { ...base, kind: "other" };
}
