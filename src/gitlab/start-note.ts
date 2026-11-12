/**
 * The note an agent posts when it starts work, and the mark that identifies it.
 *
 * The mark is an HTML comment: invisible in rendered markdown, distinct from
 * the session footer (`<!-- kit-session -->`), and written by the tool that
 * posts the note rather than by the model. Preflight reads it to find the
 * newest *real* note from a role — a start note must never become the anchor of
 * the skip rule, or a run that announces and then dies leaves the anchor after
 * the human request it was serving and the retry is skipped.
 */
export const START_NOTE_MARKER = "<!-- kit:start-note -->";

/** `text` as a start note: the sentence, then the mark. Idempotent. */
export function startNoteBody(text: string): string {
  const body = text.trim();
  if (isStartNote(body)) return body;
  return `${body}\n\n${START_NOTE_MARKER}`;
}

/** True when this note body is a start note rather than a report. */
export function isStartNote(body: string): boolean {
  return (body || "").includes(START_NOTE_MARKER);
}
