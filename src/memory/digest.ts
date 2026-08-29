const DEFAULT_MAX_CHARS = 2000;

export function trimDigestPage(
  markdown: string,
  maxChars: number = DEFAULT_MAX_CHARS,
): string {
  const trimmed = markdown.trimEnd();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function lastTimelineEntries(
  timelineMarkdown: string,
  n: number = 5,
): string {
  const lines = timelineMarkdown
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  return lines.slice(-n).join("\n");
}

export function formatMemoryDigest(parts: {
  sharedIndex: string;
  roleIndex: string;
  timeline: string;
}): string {
  const shared = trimDigestPage(parts.sharedIndex);
  const role = trimDigestPage(parts.roleIndex);
  const timeline = lastTimelineEntries(parts.timeline, 5);
  if (!shared && !role && !timeline) return "";

  const sections: string[] = ["## Memory digest"];
  if (shared) {
    sections.push("### Shared index", shared);
  }
  if (role) {
    sections.push("### Role index", role);
  }
  if (timeline) {
    sections.push("### Recent timeline", timeline);
  }
  return sections.join("\n\n");
}
