/**
 * The forge's own words in what an agent reads.
 *
 * Prompts, instructions and tool descriptions are written in GitLab's words:
 * merge request, MR, `!12`, `mr_comment`. A GitHub session reads them as
 * GitHub's: pull request, PR, `#12`, `pr_comment`. Label names stay agency's
 * (`status::ready`): the GitHub adapter reads and writes them in that form.
 */
import type { ForgeKind } from "./types.ts";

/** The change tools, which take a forge prefix. `mr_iid` is a plan key, not a tool. */
export const CHANGE_TOOLS = [
  "announce",
  "ask_human",
  "comment",
  "merge",
  "open_draft",
  "restart_job",
  "retype",
  "set_status",
  "update_description",
] as const;

const TOOL_NAME = new RegExp(`\\bmr_(${CHANGE_TOOLS.join("|")})\\b`, "g");

const GITHUB_WORDS: Array<[RegExp, string]> = [
  [TOOL_NAME, "pr_$1"],
  [/\bMerge Requests\b/g, "Pull Requests"],
  [/\bMerge Request\b/g, "Pull Request"],
  [/\bMerge requests\b/g, "Pull requests"],
  [/\bMerge request\b/g, "Pull request"],
  [/\bmerge requests\b/g, "pull requests"],
  [/\bmerge request\b/g, "pull request"],
  [/\bMRs\b/g, "PRs"],
  [/\bMR\b/g, "PR"],
  [/(^|[\s(`[])!(\d+)\b/g, "$1#$2"],
  [/\bGitLab\b/g, "GitHub"],
];

/** `text` in `kind`'s words; GitLab's text is returned unchanged. */
export function forgeText(text: string, kind: ForgeKind): string {
  if (kind !== "github") return text;
  let out = text;
  for (const [pattern, replacement] of GITHUB_WORDS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** A tool's name on `kind`: `mr_comment` is `pr_comment` on GitHub. */
export function forgeToolName(name: string, kind: ForgeKind): string {
  return kind === "github" ? name.replace(TOOL_NAME, "pr_$1") : name;
}
