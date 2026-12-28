/**
 * Manage the relay's tenants, forge connections and Rig runtimes.
 *
 *   node --experimental-strip-types scripts/tenants.ts list
 *   node --experimental-strip-types scripts/tenants.ts put-tenant <id> [name] [default-runtime]
 *   node --experimental-strip-types scripts/tenants.ts put-connection <file.json | ->
 *   node --experimental-strip-types scripts/tenants.ts put-runtime <tenant> <name> <url> <token-ref>
 *   node --experimental-strip-types scripts/tenants.ts rm-tenant <id>
 *   node --experimental-strip-types scripts/tenants.ts rm-connection <id>
 *   node --experimental-strip-types scripts/tenants.ts rm-runtime <tenant> <name>
 *   node --experimental-strip-types scripts/tenants.ts invite <github-login> --id <github-account-id> [--runtime slopkit-<name>]
 *   node --experimental-strip-types scripts/tenants.ts uninvite <github-account-id | login of an invite from before ids>
 *   node --experimental-strip-types scripts/tenants.ts waitlist
 *
 * Reads `FLUE_DATABASE_URL` (or `DATABASE_URL`), the relay's database. A
 * connection file is a `ForgeConnection` (`src/tenants/types.ts`); every
 * credential in it is a reference (`env://NAME`, `bao://path#field`), and the
 * store refuses a value. `list` prints references, never secrets.
 *
 * `invite`, `uninvite` and `waitlist` are the hosted relay's allow-list
 * (`src/tenants/hosted.ts`). Inviting an account that already installed the
 * App, so is on the waitlist, makes its tenant at once; that needs the App's
 * settings the relay has (`KIT_GITHUB_APP_ID`, `KIT_GITHUB_APP_SLUG`,
 * `KIT_GITHUB_APP_KEY_REF`, `KIT_GITHUB_APP_WEBHOOK_SECRET_REF`; the id and
 * slug may be `bao://` references, read with `BAO_ADDR` and `BAO_TOKEN`).
 * Without them the invite is kept and the relay admits the account on its
 * next delivery. `--runtime` attaches the SlopKit runtime `slopkit-<name>`
 * (an entry of `KIT_HOSTED_RUNTIMES`) when the invite makes the tenant; an id
 * that is not offered is refused with exit code 2. `--id` is the account's
 * numeric GitHub id (`gh api users/<login> --jq .id`): the relay admits an
 * installation by that id alone, so a login renamed and registered again by
 * someone else is not invited. `uninvite` stops future admissions; it leaves an existing
 * tenant alone (`rm-tenant` removes it).
 */
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { errorMessage } from "../src/errors.ts";
import { cliFlags } from "../src/util/cli-args.ts";
import {
  SLOPKIT_PREFIX,
  admitAccount,
  waitlistedAccount,
  hostedAppFromEnv,
  hostedRuntimesFromEnv,
  slopkitRegistration,
} from "../src/tenants/hosted.ts";
import { resolveEnvRefs, secretStoreFromEnv } from "../src/tenants/secrets.ts";
import { createTenantStore, loginKey } from "../src/tenants/store.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";

const USAGE = `usage: tenants.ts <list | put-tenant | put-connection | put-runtime | rm-tenant | rm-connection | rm-runtime | invite | uninvite | waitlist> …`;

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  const dsn = (process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL || "").trim();
  if (!command) {
    console.error(USAGE);
    return 2;
  }
  if (!dsn) {
    console.error("tenants: set FLUE_DATABASE_URL (or DATABASE_URL) to the relay's database");
    return 2;
  }
  const pool = new Pool({ connectionString: dsn, max: 1 });
  const store = createTenantStore(pool);
  const need = (n: number) => {
    if (args.length < n) throw new Error(USAGE);
  };
  try {
    switch (command) {
      case "list":
        console.log(JSON.stringify(await store.list(), null, 2));
        return 0;
      case "put-tenant":
        need(1);
        await store.putTenant({
          id: args[0] as string,
          name: args[1] ?? (args[0] as string),
          ...(args[2] ? { defaultRuntime: args[2] } : {}),
        });
        break;
      case "put-connection": {
        need(1);
        const source = args[0] === "-"
          ? await readStdin()
          : await readFile(args[0] as string, "utf8");
        await store.putConnection(JSON.parse(source) as ForgeConnection);
        break;
      }
      case "put-runtime":
        need(4);
        await store.putRuntime(args[0] as string, {
          name: args[1] as string,
          url: args[2] as string,
          tokenRef: args[3] as string,
        });
        break;
      case "rm-tenant":
        need(1);
        return report(await store.removeTenant(args[0] as string));
      case "rm-connection":
        need(1);
        return report(await store.removeConnection(args[0] as string));
      case "rm-runtime":
        need(2);
        return report(await store.removeRuntime(args[0] as string, args[1] as string));
      case "invite": {
        need(1);
        let runtime: string | undefined;
        let runtimeGiven = false;
        let idRaw: string | undefined;
        for (const { flag, value } of cliFlags(args)) {
          if (flag === "--runtime") {
            runtimeGiven = true;
            runtime = value();
          } else if (flag === "--id") {
            idRaw = value();
          }
        }
        if (runtimeGiven && !runtime) {
          console.error("tenants: --runtime needs a value, slopkit-<name>");
          return 2;
        }
        const accountId = idRaw === undefined ? NaN : Number(idRaw);
        if (!Number.isSafeInteger(accountId) || accountId <= 0) {
          console.error("tenants: invite needs --id <github-account-id> (gh api users/<login> --jq .id)");
          return 2;
        }
        const login = loginKey(args[0] as string);
        const offered = hostedRuntimesFromEnv(process.env);
        const entry = runtime ? offered.find((r) => `${SLOPKIT_PREFIX}${r.name}` === runtime) : undefined;
        if (runtime && !entry) {
          const names = offered.map((r) => `${SLOPKIT_PREFIX}${r.name}`).join(", ") || "none";
          console.error(`tenants: runtime ${runtime} is not in KIT_HOSTED_RUNTIMES (offered: ${names})`);
          return 2;
        }
        await store.invite({ accountId, login, runtime });
        const waiting = (await store.waitlist()).find((entry) => entry.accountId === accountId);
        if (!waiting) {
          console.log(`invited ${login}; its tenant is made when it installs the App`);
          return 0;
        }
        const env = { ...process.env };
        await resolveEnvRefs(env, secretStoreFromEnv(env), ["KIT_GITHUB_APP_ID", "KIT_GITHUB_APP_SLUG"]);
        const app = hostedAppFromEnv(env);
        if ("missing" in app) {
          console.error(
            `invited ${login}, which already installed the App; set ${app.missing.join(", ")} to make its tenant now, or the relay makes it on the account's next delivery`,
          );
          return 1;
        }
        const account = waitlistedAccount(waiting);
        if (!account) throw new Error("unreachable: the waitlist row was found by its account id");
        const tenantId = await admitAccount(store, app, account, entry ? slopkitRegistration(entry) : null);
        // The invite's runtime is used once, by this admission.
        await store.invite({ accountId, login, runtime: null });
        console.log(`invited ${login}; tenant ${tenantId} made from the waitlist`);
        return 0;
      }
      case "uninvite": {
        need(1);
        // An account id, or the login of an invite from before ids.
        const key = /^[1-9][0-9]*$/.test(args[0] as string) ? Number(args[0]) : (args[0] as string);
        return report(await store.uninvite(key));
      }
      case "waitlist":
        console.log(JSON.stringify(await store.waitlist(), null, 2));
        return 0;
      default:
        console.error(USAGE);
        return 2;
    }
    console.log("ok");
    return 0;
  } finally {
    await pool.end();
  }
}

function report(removed: boolean): number {
  console.log(removed ? "removed" : "not found");
  return removed ? 0 : 1;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`tenants: ${errorMessage(error)}`);
    process.exit(1);
  },
);
