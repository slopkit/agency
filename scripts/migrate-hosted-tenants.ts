#!/usr/bin/env node
/**
 * Move the hosted relay's tenants from login ids (`gh-<login>`) to account
 * ids (`gh-<account id>`), and give waitlist rows and invites their account
 * id. Run it before deploying the relay that keys on ids: that relay finds no
 * `gh-<login>` tenant, and admits no row or invite without an id.
 *
 *   node --experimental-strip-types scripts/migrate-hosted-tenants.ts            dry run (the default)
 *   node --experimental-strip-types scripts/migrate-hosted-tenants.ts --write    do it
 *   … --map gh-<login>=<installation id>   pick the installation of a skipped tenant
 *
 * Account ids come from the App's installations (the App JWT), never from the
 * login: see `src/tenants/migrate-hosted.ts`. `--write` also revokes the
 * tenant tokens minted for each moved tenant on every SlopKit runtime and
 * deletes the moved tenant's OpenBao paths.
 *
 * Env: FLUE_DATABASE_URL (or DATABASE_URL); the App's settings the relay has
 * (`KIT_GITHUB_APP_ID`, `KIT_GITHUB_APP_SLUG`, `KIT_GITHUB_APP_KEY_REF`,
 * `KIT_GITHUB_APP_WEBHOOK_SECRET_REF`, `GITHUB_API_URL`); `KIT_HOSTED_RUNTIMES`;
 * BAO_ADDR and BAO_TOKEN with read and write on `secret/data/tenant/…` and delete on `secret/metadata/tenant/…`
 * and read on the runtimes' admin tokens.
 */
import { Pool } from "pg";
import { appJwt } from "../src/github/app-auth.ts";
import { githubPages } from "../src/github/http.ts";
import { hostedAppFromEnv, hostedRuntimesFromEnv } from "../src/tenants/hosted.ts";
import {
  applyMigration,
  describePlan,
  planMigration,
  type Installation,
} from "../src/tenants/migrate-hosted.ts";
import { resolveEnvRefs, secretStoreFromEnv, type SecretStore } from "../src/tenants/secrets.ts";
import { createTenantStore } from "../src/tenants/store.ts";

const USAGE = "usage: migrate-hosted-tenants.ts [--write] [--map gh-<login>=<installation id> …]";

export function parseArgs(argv: string[]): { write: boolean; map: Map<string, number> } {
  const map = new Map<string, number>();
  let write = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--write") {
      write = true;
    } else if (arg === "--map") {
      const match = /^(gh-[a-z0-9][a-z0-9-]*)=([1-9][0-9]*)$/.exec(argv[++i] ?? "");
      if (!match) throw new Error(`--map takes gh-<login>=<installation id>\n${USAGE}`);
      map.set(match[1]!, Number(match[2]));
    } else {
      throw new Error(`unknown argument ${arg}\n${USAGE}`);
    }
  }
  return { write, map };
}

/** Every installation of the App, page by page, with its JWT. */
export async function appInstallations(
  apiUrl: string,
  jwt: string,
  fetchFn: typeof fetch = fetch,
): Promise<Installation[]> {
  const pages = await githubPages<Installation>({ apiUrl, token: jwt, fetchFn }, "/app/installations");
  return pages
    .filter((i) => Number.isSafeInteger(i.id) && Number.isSafeInteger(i.account?.id) && typeof i.account?.login === "string")
    .map((i) => ({ id: i.id, account: { id: i.account.id, login: i.account.login }, created_at: i.created_at }));
}

/** Revoke tokens by label or id on every SlopKit runtime. */
export function runtimeRevoker(env: NodeJS.ProcessEnv, secrets: SecretStore, fetchFn: typeof fetch = fetch) {
  return async (labels: string[], ids: string[]): Promise<string[]> => {
    const revoked: string[] = [];
    for (const runtime of hostedRuntimesFromEnv(env)) {
      const admin = await secrets.get(runtime.tokenRef);
      if (!admin) throw new Error(`${runtime.name}: ${runtime.tokenRef} is unset`);
      const base = runtime.url.replace(/\/+$/, "");
      const headers = { authorization: `Bearer ${admin}` };
      const res = await fetchFn(`${base}/v1/tokens`, { headers });
      if (!res.ok) throw new Error(`${runtime.name}: GET /v1/tokens: HTTP ${res.status}`);
      const { tokens = [] } = (await res.json()) as { tokens?: Array<{ id: string; label: string; revoked?: boolean }> };
      for (const t of tokens) {
        if (t.revoked || !(labels.includes(t.label) || ids.includes(t.id))) continue;
        const del = await fetchFn(`${base}/v1/tokens/${encodeURIComponent(t.id)}`, { method: "DELETE", headers });
        if (!del.ok && del.status !== 404) throw new Error(`${runtime.name}: revoke ${t.id}: HTTP ${del.status}`);
        revoked.push(`${runtime.name}:${t.id}`);
      }
    }
    return revoked;
  };
}

async function main(argv: string[]): Promise<number> {
  const { write, map } = parseArgs(argv);
  const dsn = (process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL || "").trim();
  if (!dsn) throw new Error("set FLUE_DATABASE_URL (or DATABASE_URL) to the relay's database");
  const env = { ...process.env };
  const secrets = secretStoreFromEnv(env);
  await resolveEnvRefs(env, secrets, ["KIT_GITHUB_APP_ID", "KIT_GITHUB_APP_SLUG"]);
  const app = hostedAppFromEnv(env);
  if ("missing" in app) throw new Error(`set ${app.missing.join(", ")}`);
  const privateKey = await secrets.get(app.keyRef);
  if (!privateKey) throw new Error(`${app.keyRef} is unset`);
  const installations = await appInstallations(app.apiUrl, appJwt({ appId: app.appId, privateKey }));
  const pool = new Pool({ connectionString: dsn, max: 1 });
  try {
    const store = createTenantStore(pool);
    const [tenants, waitlist, invites] = await Promise.all([store.list(), store.waitlist(), store.invites()]);
    const plan = planMigration({ tenants, waitlist, invites, installations, map });
    for (const line of describePlan(plan)) console.log(line);
    const changes = plan.moves.length + plan.waitlist.length + plan.invites.length;
    console.error(`${changes} change(s), ${plan.skips.length} skip(s)${write ? "" : "; dry run, pass --write to apply"}`);
    if (write && changes) {
      await applyMigration(plan, { store, secrets, app, revoke: runtimeRevoker(env, secrets) });
    }
    return plan.skips.length ? 1 : 0;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error((error as Error).message);
    process.exit(2);
  });
}
