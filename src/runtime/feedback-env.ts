/**
 * The Mob forwards a session of an opted-in project carries.
 *
 * `layers/slopkit-feedback` declares `MOB_API_KEY` as an optional secret: the
 * Mob (community.slopkit.dev) API key a session posts SlopKit feedback with.
 * Feedback is opt-in per project, so the relay forwards the key on session
 * create only when the session's project is in `KIT_FEEDBACK_PROJECTS` (a
 * comma list of `group/project`, `*` for every project). Every other session
 * gets nothing, and without the key the Flue roles do not mount the skill
 * (`useFeedbackSkill`), so a project that has not opted in never sees it.
 *
 *   - `MOB_API_KEY` — the key, when the relay holds one.
 *   - `MOB_URL` — Mob's origin, only when the relay overrides the layer's
 *     default (`https://community.slopkit.dev`).
 *
 * Blank or whitespace-only values are not forwarded.
 */
export function feedbackCreateEnv(
  projectPath: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (!feedbackEnabledFor(projectPath, env.KIT_FEEDBACK_PROJECTS)) return {};
  const key = (env.MOB_API_KEY ?? "").trim();
  if (!key) return {};
  const out: Record<string, string> = { MOB_API_KEY: key };
  const url = (env.MOB_URL ?? "").trim();
  if (url) out.MOB_URL = url;
  return out;
}

/** Whether `projectPath` opted in through `projects` (`KIT_FEEDBACK_PROJECTS`). */
export function feedbackEnabledFor(
  projectPath: string | undefined,
  projects: string | undefined,
): boolean {
  const path = (projectPath ?? "").trim();
  if (!path) return false;
  const list = (projects ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return list.includes("*") || list.includes(path);
}

/** Whether this session carries a Mob key, i.e. its project opted in. */
export function feedbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean((env.MOB_API_KEY ?? "").trim());
}

/**
 * The line every opted-in Flue role gets in its instructions, so the skill is
 * used when it matters rather than only when the model happens to look.
 */
export const FEEDBACK_INSTRUCTION =
  "This project sends feedback to SlopKit: when a SlopKit tool itself (Rig, Agency, the relay, Pot, Push, UI, …) cost you real time — a workaround, a missing tool, an unclear error, a needless human step — use the `slopkit-feedback` skill before you finish. Search Mob first and vote or comment on an existing suggestion instead of writing a duplicate; at most one new suggestion per session.";
