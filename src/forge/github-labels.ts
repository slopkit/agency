/**
 * Scoped labels on GitHub. Agency's label words are GitLab's scoped labels
 * (`status::draft`, `kit::task`); GitHub has no scopes, so the adapter writes
 * them with one colon (`status:draft`) and reads them back with two. Every
 * caller keeps one word for a label, and a whole-list label write is what keeps
 * a scope exclusive, as GitLab's scoped labels do.
 *
 * The mapping is the first `:` only: `status:draft` ⇄ `status::draft`. A
 * GitHub label that already has `::` reads as itself.
 */

const ONE_COLON = /^([^:\s]+):(?!:)/;
const TWO_COLONS = /^([^:\s]+)::/;

/** A label as GitHub stores it. */
export function toGitHubLabel(label: string): string {
  return label.replace(TWO_COLONS, "$1:");
}

/** A GitHub label as agency names it. */
export function fromGitHubLabel(label: string): string {
  if (TWO_COLONS.test(label)) return label;
  return label.replace(ONE_COLON, "$1::");
}

/** Agency's own label scopes, as they appear in prose. */
const LABELS_IN_TEXT = /\b(status|kit|human)::(?=[a-z])/g;

/**
 * Text a person reads on GitHub, with agency's labels spelled as GitHub shows
 * them: an agent writes `status::approved` (its tools take that word), a
 * reader sees the label `status:approved`.
 */
export function gitHubLabelsInText(text: string): string {
  return text.replace(LABELS_IN_TEXT, "$1:");
}

export function fromGitHubLabels(
  labels: ReadonlyArray<string | { name?: string | null }> | null | undefined,
): string[] {
  return (labels ?? [])
    .map((l) => typeof l === "string" ? l : l.name ?? "")
    .filter((name) => name !== "")
    .map(fromGitHubLabel);
}
