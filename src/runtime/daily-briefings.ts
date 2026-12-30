/**
 * The daily job text of the roles that ship a daily dispatch: guardian,
 * janitor, steward.
 *
 * Each role's job is written once here, and two consumers read it. The agent
 * module joins it to its persona sentence for the session's system brief; the
 * CLI joins it to the run's framing for the wake. Neither restates the job in
 * its own words — a paraphrase on either side is how the two texts drifted
 * apart before, with the wake describing a weaker job than the brief.
 *
 * A briefing is a pure function of the facts that change the job, and today
 * only the janitor has one: the optional focus of a manual run. The date, the
 * project path, and the pipeline belong to one run, so they stay with the
 * dispatcher — two runs on different days carry identical job text.
 *
 * This module has no dependencies on purpose: the dispatcher must not reach a
 * module that carries the Flue agent runtime, reads no clock, environment, or
 * network, and is imported by relative path from both sides so the package's
 * export map does not change.
 */

/** The guardian's daily job: align the protector layout, else rank and plan. */
export function guardianDailyBriefing(): string {
  return "First make sure this project is on the current protector layout: legacy root `protector.stack.nix` and `protector.expect.nix` move into `.protector/`, and `protector sync` regenerates `.protector/flake.nix`/`.protector/flake.lock`. If you migrate or regenerate anything, that is today's ONE `kit::protector` MR — open and merge it. Otherwise read this project's `.protector/expect.nix`, rank its suppressed violations by guessed consequence (security-relevant first), and open ONE draft `kit::spec` MR covering the most impactful 1-5, then merge it. Write that spec to `write-tech-spec`, and write the new MR's planning block with `mr_update_description` (`section: \"plan\"`) before merging. Fixes are refactors/code improvements only — never change user-visible behavior. Never silence a violation: the fix must delete the expect entry.";
}

/**
 * The janitor's survey job, pointed at `focus` when a manual run was.
 *
 * The focus is operator text (`KIT_JANITOR_FOCUS`) entering a persistent
 * system brief, so it is flattened to one line and quoted: a newline or a bare
 * sentence would otherwise read as a second instruction rather than as the
 * target of this run. A whitespace-only focus is no focus at all.
 */
export function janitorSurveyBriefing(focus?: string): string {
  return `Survey this project for structural problems and make it cheaper to change.${focusClause(focus)} Read the project's rules, enter its own dev shell (\`devenv shell -- <command>\` when the project has a \`devenv.nix\`, a \`devenv.yaml\`, or a \`flake.nix\`; \`nix develop\` when \`devenv\` is not part of it; a project with none has no shell to enter, so say so), and run its checks before you decide anything. Sweep for duplicated logic, dead code, wrong abstractions, readability traps, an API layer trapped inside a module that should be its own package, and hand-written code a maintained dependency already solves. Use the \`refactoring\` skill for the smell catalog, the safety protocol, the extraction rules, and the dependency criteria. Open at most one merge request per run: a direct \`kit::refactor\` MR — either a tidy batch (at most three moves or roughly 300 changed lines) or one larger move: a module/package extraction, one dependency adoption that deletes the code it replaces, or a structural change whose only behavior deltas are declared in the MR — or a planned \`kit::spec\` MR for structural work you do not implement. Only one of each is open at a time: \`mr_open_draft\` refuses a second MR in a lane that is already open, so leave an occupied lane to its MR and do not look for another way in. Never change a public API, a config key, or a user-visible result, and never ship an undeclared delta. If nothing is worth shipping, say so in one note and stop. Never open an empty MR.`;
}

/** The steward's daily review job, whose evidence window and spec rule agree. */
export function stewardDailyBriefing(): string {
  return "Review the setup and recent work of every agency agent and research current agentic best practices. Read yesterday's wiki entry and gather evidence for the last 7 days plus open `kit::*` MRs, then open at most one draft `kit::spec` MR — only when that evidence supports the improvement, so an empty run opens none. Write that spec to `write-tech-spec`, and write the new MR's planning block with `mr_update_description` (`section: \"plan\"`) before leaving the run — pass the `mrIid` that `mr_open_draft` returned, because a scheduled session has no MR context. Never change MR status, never merge, never edit secrets values. Use `brave-search` to find sources and `research` to read them from primary sources and capture the findings. Finish with a daily wiki entry.";
}

/**
 * The focus as one pointer clause, with its leading space, or `""` when the run
 * was not pointed anywhere. Inner double quotes become single ones so the
 * quoted target cannot be closed early and turned into a sentence.
 */
function focusClause(focus: string | undefined): string {
  const target = (focus ?? "").replace(/\s+/g, " ").trim();
  if (!target) return "";
  return ` A manual run pointed you at: "${target.replaceAll('"', "'")}".`;
}

/**
 * The indexer's daily job: bring one project's page up to date, or leave it.
 *
 * The order is the job. Retiring a stale entry before adding new ones keeps the
 * page from growing a new truth beside an old one, and the check rule is what
 * makes "still true" mean something a later run can test.
 */
export function indexerDailyBriefing(): string {
  return "Bring this project's knowledge base up to date in the memory wiki. Read `shared/projects/<slug>/index.md`, `meta.md`, and the code map the map job wrote. Mine what changed since your last run — MR description blocks first, then human comments, then human turns in session transcripts, then commits — and record the decisions behind the change with the options that were rejected. Then retire what stopped being true: every fact, known issue, and runbook command you keep must have a check from the fixed catalog in the `indexer` skill; write pages with the session's checked write tool (`memory_write`; `mcp__memory__write` on the memory layer), which runs each `verify:` line before the wiki write. An entry whose check fails or whose link no longer resolves leaves the active page and gains one line in `history.md` naming the wiki revision that held it. Decisions are superseded, never deleted. Keep `index.md` under about 40 lines. The map run writes this project's row in `shared/projects/index.md`; never edit that table, and never write `notes.md`, the code map, or `meta.md`. Never write architecture prose or a diagram: module structure comes from the map. If nothing changed and nothing is stale, write one line saying so and stop.";
}
