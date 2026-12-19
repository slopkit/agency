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
 *
 * Reads `FLUE_DATABASE_URL` (or `DATABASE_URL`), the relay's database. A
 * connection file is a `ForgeConnection` (`src/tenants/types.ts`); every
 * credential in it is a reference (`env://NAME`, `bao://path#field`), and the
 * store refuses a value. `list` prints references, never secrets.
 */
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { createTenantStore } from "../src/tenants/store.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";

const USAGE = `usage: tenants.ts <list | put-tenant | put-connection | put-runtime | rm-tenant | rm-connection | rm-runtime> …`;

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
    console.error(`tenants: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
