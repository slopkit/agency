/**
 * A GitLab webhook the relay answered with an error, named so someone can find it.
 *
 * GitLab does not retry a 4xx or 5xx delivery, so a refused event is a lost
 * label edge, a lost merge cleanup or a lost pipeline wake. On 2026-12-12 the
 * relay refused 48 merge request events in under four hours as
 * `handler error BodyTooLarge` — no project, no merge request, no event kind —
 * and nothing in the console showed it. Every refusal now writes one line and
 * one `webhook_refused` event (durable, and listed in the console) with what
 * the relay knows about the delivery at that point.
 */
import {
  getRelayObservability,
  type RelayObservability,
} from "./observability.ts";

export type WebhookRefusal = {
  /** The HTTP status the relay answered. */
  status: number;
  reason: string;
  /** GitLab's `X-Gitlab-Event` header, e.g. `Merge Request Hook`. */
  gitlabEvent: string;
  /** Body size: what was read, else the declared `Content-Length`. */
  bytes: number | null;
  /** From the parsed body; absent when the body was never parsed. */
  projectId?: string;
  mrIid?: number;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? value as Record<string, unknown>
    : null;
}

/** The project and merge request a parsed webhook body is about, when it says. */
export function webhookTarget(
  event: Record<string, unknown> | null,
): { projectId?: string; mrIid?: number } {
  if (!event) return {};
  const project = record(event.project);
  const projectId = project?.id != null
    ? String(project.id)
    : event.project_id != null
    ? String(event.project_id)
    : undefined;
  const kind = String(event.object_kind ?? "");
  const iidSource = kind === "merge_request"
    ? record(event.object_attributes)
    : record(event.merge_request);
  const iid = Number(iidSource?.iid);
  return {
    ...(projectId ? { projectId } : {}),
    ...(Number.isInteger(iid) && iid > 0 ? { mrIid: iid } : {}),
  };
}

export function webhookRefusalLine(refusal: WebhookRefusal): string {
  const parts = [
    `status=${refusal.status}`,
    `event=${JSON.stringify(refusal.gitlabEvent || "?")}`,
    `project=${refusal.projectId ?? "?"}`,
    ...(refusal.mrIid ? [`mr=!${refusal.mrIid}`] : []),
    `bytes=${refusal.bytes ?? "?"}`,
    `reason=${JSON.stringify(refusal.reason)}`,
  ];
  return `relay: webhook refused ${parts.join(" ")}`;
}

/** Log the refusal and record it as a `webhook_refused` event. */
export function recordWebhookRefusal(
  refusal: WebhookRefusal,
  obs: RelayObservability = getRelayObservability(),
): void {
  console.error(webhookRefusalLine(refusal));
  obs.recordEvent({
    kind: "webhook_refused",
    ok: false,
    ...(refusal.projectId ? { projectId: refusal.projectId } : {}),
    ...(refusal.mrIid ? { mrIid: refusal.mrIid } : {}),
    reason: refusal.reason,
    // The console renders `detail`, not `reason`.
    detail: `${refusal.status} ${refusal.reason} (${
      refusal.gitlabEvent || "?"
    }, ${refusal.bytes ?? "?"} bytes)`,
  });
}
