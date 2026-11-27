/**
 * The quickpage forwards every agency session carries.
 *
 * `layers/quickpage` declares `GAWK_PUSH_TOKEN` as an optional secret, and a
 * rig session does not inherit the relay's env, so the relay forwards the token
 * on session create, next to the role PAT. One rule for the operator
 * (`operatorCreateEnv`) and every other role (`roleCreateEnv`):
 *
 *   - `GAWK_PUSH_TOKEN` — the quickpage git push token, when the relay holds
 *     one. Optional by design: without it a session still starts and the
 *     `quickpage` skill reports the missing token when an agent tries to
 *     publish. It is not in `operatorEnvAudit` for the same reason.
 *   - `QUICKPAGE_URL` — the site, only when the relay overrides the skill's
 *     default (`https://quickpage.slopkit.dev`).
 *
 * Blank or whitespace-only values are not forwarded.
 */
export function quickpageCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["GAWK_PUSH_TOKEN", "QUICKPAGE_URL"] as const) {
    const value = (env[name] ?? "").trim();
    if (value) out[name] = value;
  }
  return out;
}
