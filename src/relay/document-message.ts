/**
 * Flue prompt for post-merge documenter runs (mode=document).
 */

export type BuildDocumentMessageOpts = {
  mrIid: number;
  title?: string;
  defaultBranch?: string;
};

export function buildDocumentModeMessage(
  opts: BuildDocumentMessageOpts,
): string {
  const title = (opts.title || "").trim() || "untitled";
  const branch = opts.defaultBranch || "main";
  return [
    `Merge request !${opts.mrIid} ("${title}") was just merged into ${branch}.`,
    `Fetch origin and check out ${branch}.`,
    "Follow persona-documenter: inventory docs, write or skip, then one note on this source MR.",
    "Do not merge this feature MR.",
  ].join("\n");
}
