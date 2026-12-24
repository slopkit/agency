import { describe, expect, it } from "vitest";
import type { HostedApp } from "../src/tenants/hosted.ts";
import { appInstallations, parseArgs, runMigration, runtimeRevoker, serialQueries } from "./migrate-hosted-tenants.ts";

const app: HostedApp = {
  appId: "1", slug: "slopkit-agency", keyRef: "bao://platform/github-app#private_key",
  webhookSecretRef: "bao://platform/github-app#webhook_secret", apiUrl: "https://api.github.com", webUrl: "https://github.com",
};

/** A database from before account ids: no account_id columns, no journal. */
function legacyDb() {
  const sql: string[] = [];
  const columns = [
    ...["id", "name", "default_runtime", "created_at", "suspended_at"].map((c) => ["agency_tenant", c]),
    ...["login", "installation_id", "created_at", "requested_runtime"].map((c) => ["agency_hosted_waitlist", c]),
    ...["login", "created_at", "runtime"].map((c) => ["agency_hosted_invite", c]),
    ...["gitlab_user_id", "username"].map((c) => ["kit_console_sessions", c]),
  ];
  const db = {
    sql,
    async query(text: string) {
      sql.push(text.trim());
      const rows = (): unknown[] => {
        if (text.includes("information_schema")) return columns.map(([table_name, column_name]) => ({ table_name, column_name }));
        if (text.includes("from agency_tenant")) return [{ id: "gh-acme", name: "acme", default_runtime: null, suspended_at: null, created_at: "2026-06-01T10:00:00.000Z" }];
        if (text.includes("from agency_hosted_waitlist")) return [{ login: "bob", installation_id: 700, account_id: null, created_at: "2026-06-02T00:00:00Z" }];
        if (text.includes("from agency_hosted_invite")) return [{ login: "carol", account_id: null }];
        if (text.includes("from kit_console_sessions")) return [{ user_id: 7, username: "acme" }];
        return [];
      };
      return { rows: rows() as never[] };
    },
  };
  return db;
}

describe("migrate-hosted-tenants", () => {
  it("is a dry run unless told --write, and reads --map", () => {
    expect(parseArgs([])).toEqual({ write: false, map: new Map() });
    expect(parseArgs(["--map", "gh-acme=501", "--write"])).toEqual({ write: true, map: new Map([["gh-acme", 501]]) });
    expect(() => parseArgs(["--map", "gh-7=x"])).toThrow(/--map/);
    expect(() => parseArgs(["--force"])).toThrow(/unknown argument/);
    expect(parseArgs(["--forget", "gh-acme"]).forget).toEqual(new Set(["gh-acme"]));
    expect(() => parseArgs(["--forget", "gh-7 x"])).toThrow(/--forget/);
  });

  it("lists every installation with the App JWT, page by page", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(`${new Headers(init?.headers).get("authorization")} ${url}`);
      const page2 = url.includes("page=2");
      return new Response(JSON.stringify([{ id: page2 ? 2 : 1, account: { id: page2 ? 20 : 10, login: "a" }, created_at: "t" }]), {
        status: 200,
        headers: page2 ? {} : { link: '<https://api.github.test/app/installations?page=2>; rel="next"' },
      });
    }) as typeof fetch;
    const got = await appInstallations("https://api.github.test/", "jwt", fetchFn);
    expect(got.map((i) => i.account.id)).toEqual([10, 20]);
    expect(seen).toEqual([
      "Bearer jwt https://api.github.test/app/installations?per_page=100",
      "Bearer jwt https://api.github.test/app/installations?page=2",
    ]);
  });

  it("revokes the legacy labels and stored ids on every SlopKit runtime, with its admin token", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${url} ${new Headers(init?.headers).get("authorization")}`);
      if (url.endsWith("/v1/tokens")) {
        return new Response(JSON.stringify({ tokens: [
          { id: "a", label: "hosted/gh-acme" }, { id: "b", label: "hosted/gh-acme/manage" },
          { id: "c", label: "hosted/gh-7" }, { id: "d", label: "x", revoked: true }, { id: "e", label: "other" },
        ] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const env = { KIT_HOSTED_RUNTIMES: JSON.stringify([{ name: "shared", label: "S", url: "https://rig.test/", tokenRef: "bao://platform/runtime/shared#token" }]) };
    const revoke = runtimeRevoker(env, { get: async () => "admin" }, fetchFn);
    expect(await revoke(["hosted/gh-acme", "hosted/gh-acme/manage"], ["e"])).toEqual(["shared:a", "shared:b", "shared:e"]);
    expect(seen).toEqual([
      "GET https://rig.test/v1/tokens Bearer admin",
      "DELETE https://rig.test/v1/tokens/a Bearer admin",
      "DELETE https://rig.test/v1/tokens/b Bearer admin",
      "DELETE https://rig.test/v1/tokens/e Bearer admin",
    ]);
  });

  it("dry run: reads a schema from before ids in a read-only transaction and writes nothing", async () => {
    const db = legacyDb();
    const lines: string[] = [];
    const code = await runMigration({ write: false, map: new Map() }, {
      db, app, secrets: { get: async () => null },
      installations: async () => [
        { id: 501, account: { id: 7, login: "acme" }, created_at: "2026-06-01T09:59:00Z" },
        { id: 700, account: { id: 77, login: "bob" }, created_at: "2026-06-02T00:00:00Z" },
      ],
      accounts: async (list) => new Map(list.map((i) => [i.account.id, { createdAt: "2015-01-01T00:00:00Z" }])),
      revoke: async () => {
        throw new Error("the dry run revoked");
      },
      log: (l) => lines.push(l), warn: () => {},
    });
    expect(code).toBe(1);
    expect(db.sql[0]).toBe("begin transaction read only");
    expect(db.sql.at(-1)).toBe("rollback");
    for (const statement of db.sql) expect(statement).toMatch(/^(select|begin transaction read only$|rollback$)/);
    expect(lines).toEqual([
      expect.stringMatching(/^move gh-acme -> gh-7 \(by login; account acme id 7 created 2015-01-01T00:00:00Z, installation 501 created/),
      "waitlist bob: account id 77 (installation 700)",
      expect.stringMatching(/^skip invite carol: /),
    ]);
  });

  it("--write adds only the migration's columns and journal before it moves anything", async () => {
    const db = legacyDb();
    await runMigration({ write: true, map: new Map() }, {
      db, app, secrets: { get: async () => null, put: async () => {}, remove: async () => {} },
      installations: async () => [],
      accounts: async () => new Map(),
      revoke: async () => [],
      log: () => {}, warn: () => {},
    });
    const ddl = db.sql.filter((s) => /^(alter|create|drop)/i.test(s) || /\n\s*(alter|create|drop)/i.test(s));
    expect(ddl.join("\n")).not.toMatch(/drop constraint|unique index/);
    expect(ddl.join("\n")).toMatch(/add column if not exists account_id/);
    expect(ddl.join("\n")).toMatch(/create table if not exists agency_hosted_migration/);
  });

  it("sends one query at a time on the one connection", async () => {
    let busy = 0;
    let most = 0;
    const db = serialQueries({
      async query(sql: string) {
        most = Math.max(most, ++busy);
        await new Promise((r) => setTimeout(r, 1));
        busy--;
        if (sql === "bad") throw new Error("bad");
        return { rows: [] };
      },
    });
    await Promise.all([db.query("a"), db.query("bad").catch(() => {}), db.query("c")]);
    expect(most).toBe(1);
  });

  it("--forget drops a journal entry: planned without it in the dry run, deleted with --write", async () => {
    for (const write of [false, true]) {
      const db = legacyDb();
      const query = db.query.bind(db);
      db.query = async (text: string, params?: unknown[]) => {
        if (text.includes("information_schema")) {
          const r = await query(text);
          return { rows: [...r.rows, ...["legacy_id", "tenant_id", "installation_id", "target_written"].map((c) => ({ table_name: "agency_hosted_migration", column_name: c }))] as never[] };
        }
        if (text.startsWith("select") && text.includes("from agency_hosted_migration")) {
          sqlParams.push(params);
          return { rows: [{ legacy_id: "gh-acme", tenant_id: "gh-9", installation_id: 600, target_written: false }] as never[] };
        }
        return query(text);
      };
      const sqlParams: unknown[] = [];
      const lines: string[] = [];
      await runMigration({ write, map: new Map([["gh-acme", 501]]), forget: new Set(["gh-acme"]) }, {
        db, app, secrets: { get: async () => null, put: async () => {}, remove: async () => {} },
        installations: async () => [{ id: 501, account: { id: 7, login: "acme" }, created_at: "2026-06-01T09:59:00Z" }],
        accounts: async () => new Map(), revoke: async () => [], log: (l) => lines.push(l), warn: () => {},
      });
      expect(lines[0]).toMatch(/^forget gh-acme: the move to gh-9/);
      expect(lines.some((l) => l.startsWith("move gh-acme -> gh-7 (by --map"))).toBe(true);
      expect(db.sql.includes("delete from agency_hosted_migration where legacy_id = $1")).toBe(write);
    }
  });
});
