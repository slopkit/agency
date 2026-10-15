/**
 * Rendering rules for the delivered turns a presenter sees.
 *
 * There is no production CLI presenter in this repo: `flue run` appears only in
 * `README.md` and old design docs, and `flue-agent-server` hands its stream to
 * `@flue/runtime`'s own projector. So "the presenters agree with the new lane"
 * has nothing in-tree to hook. What it *can* have is the decision, in one place,
 * named and tested — this module — so the next presenter (a CLI, a transcript
 * page, an export) renders a machine wake the same way instead of re-deriving
 * it from the prompt text.
 *
 * The input is the same pair the delivered payload carries and the trigger
 * context persists: `wakeOrigin` and `wakeExpectsReply`.
 */
import { WAKE_ORIGIN_KEY, WAKE_EXPECTS_REPLY_KEY } from "./wake-delivery.ts";

export { WAKE_EXPECTS_REPLY_KEY, WAKE_ORIGIN_KEY };

/** How a presenter should render one delivered turn. */
export type TurnLane = "chat" | "activity";

export type WakeMarkers = {
  wakeOrigin?: unknown;
  wakeExpectsReply?: unknown;
};

/**
 * A human's turn reads as chat. A machine wake — split, epic-split, document,
 * or a wipe — is *activity*: visible, but not pretending to be a person asking
 * a question. `agent` is the shared mode for a human note and a label
 * transition, so it is chat.
 */
export function turnLane(markers: WakeMarkers): TurnLane {
  const origin = typeof markers[WAKE_ORIGIN_KEY] === "string"
    ? markers[WAKE_ORIGIN_KEY] as string
    : "agent";
  return origin === "agent" ? "chat" : "activity";
}

/**
 * One line for a presenter's compact view. A chat turn reads as the prompt; an
 * activity turn is labelled with its origin so the lane stays readable when a
 * wipe or a split prompt lands in it.
 */
export function formatTurnLine(
  markers: WakeMarkers,
  text: string,
): string {
  const lane = turnLane(markers);
  if (lane === "chat") return text;
  const origin = typeof markers[WAKE_ORIGIN_KEY] === "string"
    ? markers[WAKE_ORIGIN_KEY] as string
    : "wake";
  return `[${origin}] ${text}`;
}
