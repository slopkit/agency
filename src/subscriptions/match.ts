/**
 * The subscription matcher, pure.
 *
 * Truth table (see `match.test.ts`):
 *   - `pipeline` matches `object_kind === "pipeline"` on the same project, and a
 *     pinned `ref` must equal the event's ref (an event with no ref never
 *     matches a pinned subscription).
 *   - `mr` matches `object_kind === "merge_request"` on the same project, and a
 *     pinned `mrIid` must equal the event's iid.
 *   - `all` matches both of those and never `push` / `note` / `issue`.
 */
import type { Subscription, SubscriptionEvent } from "./types.ts";

export function matchSubscription(
  sub: Subscription,
  event: SubscriptionEvent,
): boolean {
  if (sub.projectId !== event.projectId) return false;
  const isPipeline = event.object_kind === "pipeline";
  const isMr = event.object_kind === "merge_request";
  if (!isPipeline && !isMr) return false; // push/note/issue never match
  if (sub.object === "all") return true;
  if (sub.object === "pipeline") {
    if (!isPipeline) return false;
    return sub.ref === undefined ? true : sub.ref === event.ref;
  }
  // sub.object === "mr"
  if (!isMr) return false;
  return sub.mrIid === undefined ? true : sub.mrIid === event.mrIid;
}
