/**
 * GitHub webhook deliveries as forge events, and the `X-Hub-Signature-256`
 * check that admits them.
 *
 * GitHub names the event in the `X-GitHub-Event` header, not the body, so the
 * converter takes both. Words are mapped to the ones the relay already reads
 * from GitLab: `opened` is `open`, a merged close is `merge`, a label change
 * is an `update` with its delta, and labels come back with two colons
 * (`./github-labels.ts`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { fromGitHubLabel, fromGitHubLabels } from "./github-labels.ts";
import { ciStatus } from "./github.ts";
import type {
  EventActor,
  EventChange,
  EventRepo,
  ForgeEvent,
} from "./events.ts";

type Obj = Record<string, unknown>;

function record(value: unknown): Obj | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Obj
    : undefined;
}

/**
 * True when `signature` (`sha256=<hex>`) is the HMAC of `body` under `secret`.
 * The body must be the raw bytes GitHub sent, before any JSON parse.
 */
export function verifyGitHubSignature(
  secret: string,
  body: string | Buffer,
  signature: string | null | undefined,
): boolean {
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = Buffer.from(
    "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
  );
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function repoFromGitHub(payload: Obj): EventRepo | null {
  const repo = record(payload.repository);
  if (!repo?.id) return null;
  const path = typeof repo.full_name === "string" ? repo.full_name : undefined;
  const owner = record(repo.owner);
  const namespace = typeof owner?.login === "string"
    ? owner.login
    : path?.split("/")[0];
  return {
    id: String(repo.id),
    ...(typeof repo.default_branch === "string"
      ? { defaultBranch: repo.default_branch }
      : {}),
    ...(path ? { path } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

function actorOf(value: unknown): EventActor | undefined {
  const user = record(value);
  if (!user) return undefined;
  return {
    ...(user.id !== undefined ? { id: user.id as number } : {}),
    ...(typeof user.login === "string" ? { username: user.login } : {}),
  };
}

function changeOf(pr: Obj): EventChange {
  const merged = Boolean(pr.merged_at) || pr.merged === true;
  const base = record(pr.base);
  const head = record(pr.head);
  const author = actorOf(pr.user);
  const url = typeof pr.html_url === "string" ? pr.html_url : "";
  const state = merged ? "merged" : pr.state === "open" ? "open" : pr.state === "closed" ? "closed" : "";
  return {
    number: Number(pr.number ?? 0),
    id: Number(pr.id ?? 0),
    title: String(pr.title ?? ""),
    state,
    labels: fromGitHubLabels(pr.labels as Array<{ name?: string }> | undefined),
    ...(url ? { url } : {}),
    ...(typeof base?.ref === "string" ? { targetBranch: base.ref } : {}),
    ...(typeof head?.ref === "string" ? { sourceBranch: head.ref } : {}),
    ...(pr.merged_at !== undefined
      ? { mergedAt: pr.merged_at as string | null }
      : {}),
    ...(author ? { author } : {}),
  };
}

/** A pull request action in the relay's words. */
function changeAction(action: string, pr: Obj): string {
  switch (action) {
    case "opened":
      return "open";
    case "reopened":
      return "reopen";
    case "closed":
      return pr.merged === true || pr.merged_at ? "merge" : "close";
    case "edited":
    case "synchronize":
    case "labeled":
    case "unlabeled":
    case "ready_for_review":
    case "converted_to_draft":
      return "update";
    default:
      return action;
  }
}

const ZERO_SHA = /^0+$/;

/** `author_association` values that come with write access to the repository. */
const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** `{ authorCanWrite }` from a comment or review, when it names an association. */
function writerOf(entry: Obj): { authorCanWrite?: boolean } {
  const association = entry.author_association;
  return typeof association === "string"
    ? { authorCanWrite: WRITERS.has(association) }
    : {};
}

/** One GitHub delivery as a forge event. */
export function gitHubEvent(name: string, payload: Obj): ForgeEvent {
  const repo = repoFromGitHub(payload);
  const actor = actorOf(payload.sender);
  const action = String(payload.action ?? "");
  const base = {
    hostKind: action ? `${name}.${action}` : name,
    repo,
    ...(actor ? { actor } : {}),
  };

  if (name === "push") {
    const after = String(payload.after ?? "");
    const before = String(payload.before ?? "");
    const ref = String(payload.ref ?? "");
    const deleted = payload.deleted === true || ZERO_SHA.test(after);
    return {
      ...base,
      kind: "push",
      ref,
      sha: deleted || !ref.startsWith("refs/heads/") || !after ? null : after,
      previousSha: !before || ZERO_SHA.test(before) ? null : before,
      deleted,
    };
  }

  const pr = record(payload.pull_request);

  if (name === "pull_request" && pr) {
    const label = record(payload.label);
    const labelName = typeof label?.name === "string"
      ? fromGitHubLabel(label.name)
      : null;
    return {
      ...base,
      kind: "change",
      action: changeAction(action, pr),
      change: changeOf(pr),
      labelDelta: {
        added: action === "labeled" && labelName ? [labelName] : [],
        removed: action === "unlabeled" && labelName ? [labelName] : [],
      },
    };
  }

  if (name === "issue_comment" && action === "created") {
    const comment = record(payload.comment) ?? {};
    const issue = record(payload.issue) ?? {};
    const note = {
      ...(typeof comment.id === "number" ? { id: comment.id } : {}),
      body: String(comment.body ?? ""),
      system: false,
    };
    if (issue.pull_request) {
      return { ...base, kind: "note", note, change: changeOf(issue), ...writerOf(comment) };
    }
    return {
      ...base,
      kind: "note",
      note,
      issueNumber: Number(issue.number ?? 0),
      ...writerOf(comment),
    };
  }

  if (name === "pull_request_review_comment" && action === "created" && pr) {
    const comment = record(payload.comment) ?? {};
    return {
      ...base,
      kind: "note",
      note: {
        ...(typeof comment.id === "number" ? { id: comment.id } : {}),
        body: String(comment.body ?? ""),
        system: false,
      },
      change: changeOf(pr),
      ...writerOf(comment),
    };
  }

  if (name === "pull_request_review" && action === "submitted" && pr) {
    const review = record(payload.review) ?? {};
    const body = String(review.body ?? "").trim();
    if (body) {
      return {
        ...base,
        kind: "note",
        note: {
          ...(typeof review.id === "number" ? { id: review.id } : {}),
          body,
          system: false,
        },
        change: changeOf(pr),
        ...writerOf(review),
      };
    }
  }

  const run = record(payload.workflow_run);
  if (name === "workflow_run" && run && action === "completed") {
    const pulls = Array.isArray(run.pull_requests)
      ? run.pull_requests as Obj[]
      : [];
    // The payload's pull requests carry no author, so `changeAuthor` stays unset.
    const first = pulls[0];
    return {
      ...base,
      kind: "ci",
      runId: Number(run.id ?? 0),
      status: ciStatus({
        status: String(run.status ?? ""),
        conclusion: run.conclusion == null ? null : String(run.conclusion),
      }),
      ref: String(run.head_branch ?? ""),
      url: String(run.html_url ?? ""),
      changeNumber: first ? Number(first.number ?? 0) || null : null,
    };
  }

  const issue = record(payload.issue);
  if (name === "issues" && issue) {
    return {
      ...base,
      kind: "issue",
      action: action === "opened" ? "open" : action === "closed" ? "close" : action === "reopened" ? "reopen" : "update",
      number: Number(issue.number ?? 0),
    };
  }

  return { ...base, kind: "other" };
}
