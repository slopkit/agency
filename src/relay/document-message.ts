/**
 * Flue prompt for post-merge documenter runs (mode=document).
 */

export type BuildDocumentMessageOpts = {
  mrIid?: number;
  title?: string;
  defaultBranch?: string;
  commitSha?: string;
};

export function buildDocumentModeMessage(
  opts: BuildDocumentMessageOpts,
): string {
  const branch = opts.defaultBranch || "main";
  const sha = (opts.commitSha || "").trim();
  if (sha && !(opts.mrIid && opts.mrIid > 0)) {
    return [
      `Commit ${sha.slice(0, 12)} was pushed directly to ${branch}.`,
      `Fetch origin and check out ${branch}.`,
      "Follow persona-documenter: inventory docs, write or skip, then one note on this commit (no source MR).",
      "Do not invent a feature MR to merge.",
    ].join("\n");
  }
  const title = (opts.title || "").trim() || "untitled";
  return [
    `Merge request !${opts.mrIid} ("${title}") was just merged into ${branch}.`,
    `Fetch origin and check out ${branch}.`,
    "Follow persona-documenter: inventory docs, write or skip, then one note on this source MR.",
    "Do not merge this feature MR.",
  ].join("\n");
}
