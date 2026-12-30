/**
 * Tests decide the Rig child tokens themselves. CI sets `RIG_TOKEN_<ROLE>` as
 * group variables for the relay deploy, and a role with a child token takes a
 * different path (its PAT goes into the token's secret bag, not the session
 * env), so leaving them in `process.env` would change what tests see.
 */
for (const key of Object.keys(process.env)) {
  if (key.startsWith("RIG_TOKEN_")) delete process.env[key];
}

// The default branch's CI jobs hold the production DSN. The relay reads it from
// the environment on every dispatch, so a test that forgot to clear it waited on
// the runner's database tunnel, and a hung tunnel timed out whole files. No test
// inherits it; the one that wants a real Postgres reads the renamed variable.
const testDsn = process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL;
if (testDsn) process.env.KIT_TEST_DATABASE_URL = testDsn;
delete process.env.FLUE_DATABASE_URL;
delete process.env.DATABASE_URL;

// CI jobs also hold the production runtime's address and administrative token.
// The relay reads both from the environment when it starts an operator, so tests
// minted real control tokens there and timed out whenever the runtime was slow.
delete process.env.RIG_RUNTIME_URL;
delete process.env.RIG_RUNTIME_TOKEN;
