/**
 * Regenerate `layers/pile-roles/shared` from `src/skills`: Agency's own skills
 * that hold on Pile too, with GitLab's words replaced.
 *
 *   node scripts/sync-pile-skills.ts
 *
 * A replacement whose text is not in the skill any more is an error, so an edit
 * in `src/skills` cannot silently leave a merge request in what a Pile session
 * reads. `scripts/pile-roles.test.ts` compares the files with this.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const SHARED_DIR = "layers/pile-roles/shared";

/** The skill, and what is said differently on Pile. */
export const SHARED_SKILLS: Record<string, ReadonlyArray<readonly [string, string]>> = {
  "code-review": [
    ["the MR target / merge-base:", "its merge-base with the default branch:"],
    ["the originating `.slopkit` plan/spec?", "the plan of the Thread?"],
    [
      "Use the merge request target branch (or its merge-base with `HEAD`) unless the human named another fixed point. The MR context's `Branches` line names both: the fixed point is `origin/<target>`.",
      "Use the repository's default branch unless a person named another fixed point: `origin/<target>` below.",
    ],
    [
      "The checkout is not refreshed between wakes, so first run",
      "Nobody refreshes the clone between Turns, so first run",
    ],
    ["`git merge --ff-only origin/<source>`", "`git merge --ff-only origin/<the Thread's branch>`"],
    ["the commit the last wake saw", "the commit the last Turn saw"],
    ["in place of the MR diff", "in place of the Thread's diff"],
    [
      "1. Plan/spec files under `.slopkit/` for this MR (task → epic → spec chain).\n2. Issue/MR references in commit messages — fetch via GitLab tools when needed.\n3. A path the user passed as an argument.\n4. If nothing is found, ask via `mr_comment`. If they say there isn't one, the **Spec** axis skips and reports \"no spec available\".",
      "1. The file `plan.md` of the Stage that planned, or its Outcome when there is none.\n2. The Thread's first message and what people wrote since: `read_thread`.\n3. A spec file those name.\n4. If nothing says what was wanted, the **Spec** axis skips and reports \"no spec available\".",
    ],
    [
      "Post one `mr_comment`. Its first line",
      "The findings are a file of the review Stage, `review.md`. Its first line",
    ],
    [
      "The note is the list of things the author has to act on or decide.",
      "It is the list of things the author has to act on or decide.",
    ],
    ["With no findings the whole note is:", "With no findings there is no file, and the Outcome is:"],
  ],
  "diagnosing-bugs": [
    ["Stop and say so explicitly via `mr_comment`.", "Stop and say so explicitly with `ask`."],
    [
      "**Show the ranked list to the user via `mr_comment` before testing.**",
      "**Show the ranked list in the Thread with `say` before testing.**",
    ],
  ],
  "domain-modeling": [],
  "quality-bar": [
    [
      "an unrelated cleanup in this\nMR is a review comment waiting to happen. That holds for every role but the\njanitor, whose lane is exactly one such move when a seam already exists; its\n`refactoring` skill says when that is.",
      "an unrelated cleanup in this\nThread is a review comment waiting to happen.",
    ],
  ],
  "receiving-code-review": [
    ["before you return the MR to review", "before the work goes back to review"],
    ["ASK via `mr_comment` for clarification", "ASK with `say` for clarification"],
    [
      "\n## GitHub Thread Replies\n\nWhen replying to inline review comments on GitHub, reply in the comment thread (`gh api repos/{owner}/{repo}/pulls/{pr}/comments/{id}/replies`), not as a top-level PR comment.\n",
      "",
    ],
  ],
  "review-documentation": [["the merge request that made it", "the Thread that made it"]],
  tdd: [["Confirm with `mr_ask_human` when the human must choose.", "Use `ask` when a person must choose."]],
  "verification-before-completion": [],
};

function filesUnder(dir: string, rel = ""): string[] {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
    const child = join(rel, entry.name);
    return entry.isDirectory() ? filesUnder(dir, child) : [child];
  });
}

/** Path below `SHARED_DIR` to text, for every file. */
export function sharedSkills(): Map<string, string> {
  const out = new Map<string, string>();
  for (const [skill, words] of Object.entries(SHARED_SKILLS)) {
    const dir = join("src/skills", skill);
    for (const file of filesUnder(dir)) {
      let text = readFileSync(join(dir, file), "utf8");
      if (file === "SKILL.md") {
        for (const [from, to] of words) {
          if (text.split(from).length !== 2) {
            throw new Error(`${dir}/SKILL.md has this ${text.split(from).length - 1} times instead of once: ${from}`);
          }
          text = text.replace(from, () => to);
        }
      }
      out.set(join(skill, file), text);
    }
  }
  return out;
}

if (import.meta.main) {
  rmSync(SHARED_DIR, { recursive: true, force: true });
  for (const [file, text] of sharedSkills()) {
    const to = join(SHARED_DIR, file);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
}
