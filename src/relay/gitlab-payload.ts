/**
 * What a GitLab payload says, read once.
 *
 * The relay receives webhook events and reads MR objects from the API, and both
 * carry the same shapes: a labels field that is either strings or objects, the
 * project identity, the push ref and sha, and the label delta an update
 * carries. Those readers lived inside `relay/server.ts`, so a payload-shape
 * change and a routing change shared one diff. Everything here is pure — no
 * request, no environment, no client — so the vocabulary can be tested on its
 * own.
 */
import {
  isAccessTokenUsername,
  isMachineUsername,
} from "../agents/identities.ts";
import { isKitLabel, isStatusLabel } from "../gitlab/labels.ts";
import type { ForgeEvent } from "../forge/events.ts";

/** Pipeline trigger variables for the issue-sync job (`kit:sync-webhook`). */
export type TriggerVars = Record<string, string>;

/** GitLab's "no commit" after-sha, sent when a ref is deleted. */
const DELETED_SHA = "0000000000000000000000000000000000000000";

/** Branch push checkout SHA, or null for tags / deleted refs / non-push. */
export function pushCheckoutSha(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const body = event as Record<string, unknown>;
  if (body.object_kind !== "push") return null;
  const ref = String(body.ref ?? "");
  if (!ref.startsWith("refs/heads/")) return null;
  const sha = String(body.checkout_sha ?? body.after ?? "").trim();
  if (!sha || sha === DELETED_SHA) return null;
  return sha;
}

/**
 * The ref's previous SHA on a branch push, or null when there is none (a new
 * branch sends all zeros) or the event is not a branch push. Push sync uses it
 * with the checkout SHA to resolve the changed paths; a push with no previous
 * SHA writes nothing rather than projecting the whole tree.
 */
export function pushPreviousSha(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const body = event as Record<string, unknown>;
  if (body.object_kind !== "push") return null;
  const ref = String(body.ref ?? "");
  if (!ref.startsWith("refs/heads/")) return null;
  const sha = String(body.before ?? "").trim();
  if (!sha || sha === DELETED_SHA) return null;
  return sha;
}

/** Whether a push event reports a branch deletion (all-zero `after`). */
export function pushDeletedBranch(event: unknown): boolean {
  if (!event || typeof event !== "object") return false;
  const body = event as Record<string, unknown>;
  if (body.object_kind !== "push") return false;
  const ref = String(body.ref ?? "");
  if (!ref.startsWith("refs/heads/")) return false;
  return String(body.after ?? "").trim() === DELETED_SHA;
}

export function labelTitles(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((l) => {
      if (typeof l === "string") return l;
      const o = l as { title?: string; name?: string };
      return o.title || o.name || "";
    })
    .filter(Boolean);
}

export function labelDelta(event: unknown): { added: string[]; removed: string[] } {
  if (!event || typeof event !== "object") return { added: [], removed: [] };
  const changes = (event as Record<string, unknown>).changes as
    | { labels?: { previous?: unknown; current?: unknown } }
    | undefined;
  if (!changes?.labels) return { added: [], removed: [] };
  const prev = new Set(labelTitles(changes.labels.previous));
  const curr = new Set(labelTitles(changes.labels.current));
  return {
    added: [...curr].filter((l) => !prev.has(l)),
    removed: [...prev].filter((l) => !curr.has(l)),
  };
}

/** True when kit:: or status:: labels were added/removed (not next:: alone). */
export function hasKitOrStatusLabelChange(event: unknown): boolean {
  return touchesKitOrStatus(labelDelta(event));
}

/** Whether a label delta adds or removes a `kit::` or `status::` label. */
export function touchesKitOrStatus(
  delta: { added: readonly string[]; removed: readonly string[] },
): boolean {
  return [...delta.added, ...delta.removed].some((l) =>
    isKitLabel(l) || isStatusLabel(l)
  );
}

export function labelsFrom(source: unknown): string[] {
  if (!source || typeof source !== "object") return [];
  return labelTitles((source as Record<string, unknown>).labels);
}

/**
 * Map a GitLab webhook payload to pipeline trigger variables for **issue sync**
 * only (`kit:sync-webhook`). Agent MR events enqueue jobs instead.
 */
export function mapWebhookToTriggerVars(event: ForgeEvent): TriggerVars | null {
  const username = event.actor?.username;

  if (event.kind === "issue") {
    // A pipeline per issue write is not free: the stall report's own nightly
    // bookkeeping lands here and starts the full `main` pipeline seconds after
    // the maintenance schedule starts the same work. Access-token actors are
    // the only ones dropped — humans and `bot-*` roles keep syncing.
    if (isAccessTokenUsername(username)) return null;
    return {
      KIT_EVENT: "issue",
      KIT_ACTION: event.action,
      KIT_IID: String(event.number),
      KIT_MESSAGE: `Sync issue #${event.number} (${event.action})`,
    };
  }

  if (event.kind === "note") {
    if (isMachineUsername(username)) return null;
    if (event.note.system) return null;
    // MR notes enqueue agent jobs; only issue notes still trigger sync.
    if (event.change) return null;
    if (event.issueNumber === undefined) return null;
    return {
      KIT_EVENT: "note",
      KIT_ACTION: "note",
      KIT_IID: String(event.issueNumber),
      KIT_NOTE_BODY: event.note.body.slice(0, 4000),
      KIT_MESSAGE: `Issue note on #${event.issueNumber}`,
    };
  }

  return null;
}

export function projectFromWebhook(event: unknown): {
  id: string;
  defaultBranch: string;
  pathWithNamespace?: string;
  namespace?: string;
} | null {
  if (!event || typeof event !== "object") return null;
  const project = (event as Record<string, unknown>).project as
    | {
      id?: number | string;
      default_branch?: string;
      path_with_namespace?: string;
      namespace?: string | { full_path?: string; path?: string };
    }
    | undefined;
  if (!project?.id) return null;
  const pathWithNamespace = project.path_with_namespace?.trim() || undefined;
  let namespace: string | undefined;
  if (typeof project.namespace === "string" && project.namespace.trim()) {
    namespace = project.namespace.trim();
  } else if (project.namespace && typeof project.namespace === "object") {
    namespace =
      project.namespace.full_path?.trim() || project.namespace.path?.trim() ||
      undefined;
  } else if (pathWithNamespace?.includes("/")) {
    namespace = pathWithNamespace.slice(0, pathWithNamespace.lastIndexOf("/"));
  }
  return {
    id: String(project.id),
    defaultBranch: project.default_branch || "main",
    ...(pathWithNamespace ? { pathWithNamespace } : {}),
    ...(namespace ? { namespace } : {}),
  };
}
