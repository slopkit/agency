/**
 * Tests decide the Rig child tokens themselves. CI sets `RIG_TOKEN_<ROLE>` as
 * group variables for the relay deploy, and a role with a child token takes a
 * different path (its PAT goes into the token's secret bag, not the session
 * env), so leaving them in `process.env` would change what tests see.
 */
for (const key of Object.keys(process.env)) {
  if (key.startsWith("RIG_TOKEN_")) delete process.env[key];
}
