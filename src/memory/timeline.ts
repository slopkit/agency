export type TimelineEntryInput = {
  date: string;
  repo: string;
  mrIid: number;
  mrUrl: string;
  commitSha: string;
  commitSubject: string;
  what: string;
};

export function formatTimelineEntry(input: TimelineEntryInput): string {
  const shortSha = input.commitSha.slice(0, 7);
  return [
    `- **${input.date}** · \`${input.repo}\` · !${input.mrIid} · \`${shortSha}\` — ${input.commitSubject}`,
    `  - what: ${input.what}`,
  ].join("\n");
}
