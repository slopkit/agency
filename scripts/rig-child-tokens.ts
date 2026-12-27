#!/usr/bin/env node
/**
 * Mint Agency's Rig tokens and fill their secret bags. An operator runs this by
 * hand against the runtime; nothing in CI or the relay calls it.
 *
 *   root          With the runtime's administrative token, mint Agency's root
 *                 token (`label agency`; `session:create`, `acp`, `tokens:mint`,
 *                 `secrets:write`; every Agency agent). Prints
 *                 `RIG_AGENCY_TOKEN=…` once.
 *   mint [ROLE…]  With the root, mint one child per role (`label agency/<role>`;
 *                 `session:create`, `acp`; the agent `agency-<role>` only; an
 *                 empty bag) and write the role's PAT (`KIT_TOKEN_<ROLE>`) into
 *                 its bag as `GITLAB_TOKEN` (and `GITHUB_TOKEN` with
 *                 `KIT_FORGE=github`). Prints `RIG_TOKEN_<ROLE>=…` per role.
 *                 Refuses a role whose PAT is unset, and a role that already has
 *                 a live child, unless `--again`.
 *   sync [ROLE…]  With the root, write each role's current PAT into the bag of
 *                 its live child: the rotation step after `kit:ensure-identities
 *                 --rotate`. Running sessions take it at their next turn.
 *   status        With the root, list the children and the secret names in
 *                 their bags (never values).
 *
 * No ROLE means every role (`ALL_KIT_ROLES`). Revoke with `rig token revoke
 * <id>`: the child's sessions are stopped and archived.
 *
 * Env: RIG_RUNTIME_URL; RIG_RUNTIME_TOKEN (the administrative token, `root`
 * only); RIG_AGENCY_TOKEN (the root, every other command); KIT_TOKEN_<ROLE>
 * (`mint`, `sync`); KIT_FORGE.
 *
 * Output on stdout is the tokens only (`NAME=value` lines), so it can be piped
 * into a secret store; progress goes to stderr.
 */
import { errorMessage } from "../src/errors.ts";
import { ALL_KIT_ROLES } from "../src/roles.ts";
import {
  roleAgentName,
  roleBagSecretNames,
  roleRigTokenVar,
} from "../src/runtime/rig-tokens.ts";

export const ROOT_LABEL = "agency";
export const CHILD_SCOPES = ["session:create", "acp"] as const;
export const ROOT_SCOPES = [...CHILD_SCOPES, "tokens:mint", "secrets:write"] as const;

export function childLabel(role: string): string {
  return `${ROOT_LABEL}/${role}`;
}

type TokenView = {
  id: string;
  label: string;
  revoked?: boolean;
  parent?: string;
  agents?: string[];
  secrets?: string[];
};

export type RigTokensIo = {
  fetch?: typeof fetch;
  out?: (line: string) => void;
  err?: (line: string) => void;
};

class RigApi {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchFn: typeof fetch;

  constructor(baseUrl: string, token: string, fetchFn: typeof fetch) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.fetchFn = fetchFn;
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  mint(body: Record<string, unknown>): Promise<{ id: string; token: string }> {
    return this.call("POST", "/v1/tokens", body) as Promise<{ id: string; token: string }>;
  }

  async list(): Promise<TokenView[]> {
    const body = (await this.call("GET", "/v1/tokens")) as { tokens?: TokenView[] };
    return body.tokens ?? [];
  }

  async setSecret(id: string, name: string, value: string): Promise<void> {
    await this.call(
      "PUT",
      `/v1/tokens/${encodeURIComponent(id)}/secrets/${encodeURIComponent(name)}`,
      { value },
    );
  }
}

function need(env: NodeJS.ProcessEnv, name: string): string {
  const value = (env[name] || "").trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function rolesFrom(args: string[]): string[] {
  const named = args.filter((arg) => !arg.startsWith("--"));
  if (named.length === 0) return [...ALL_KIT_ROLES];
  const known = new Set<string>(ALL_KIT_ROLES);
  for (const role of named) {
    if (!known.has(role)) throw new Error(`unknown role ${role}`);
  }
  return named;
}

/** The live child of the root labelled for `role`, if any. */
function liveChild(tokens: TokenView[], role: string): TokenView | undefined {
  return tokens.find((t) => t.label === childLabel(role) && !t.revoked && t.parent);
}

export async function runRigTokens(
  argv: string[],
  env: NodeJS.ProcessEnv,
  io: RigTokensIo = {},
): Promise<void> {
  const out = io.out ?? ((line: string) => console.log(line));
  const err = io.err ?? ((line: string) => console.error(line));
  const fetchFn = io.fetch ?? fetch;
  const [command, ...args] = argv;
  const baseUrl = need(env, "RIG_RUNTIME_URL").replace(/\/+$/, "");

  if (command === "root") {
    const admin = new RigApi(baseUrl, need(env, "RIG_RUNTIME_TOKEN"), fetchFn);
    const minted = await admin.mint({
      label: ROOT_LABEL,
      scopes: [...ROOT_SCOPES],
      agents: ALL_KIT_ROLES.map(roleAgentName),
      copyBag: false,
    });
    err(`minted root ${minted.id} (label ${ROOT_LABEL})`);
    out(`RIG_AGENCY_TOKEN=${minted.token}`);
    return;
  }

  const root = new RigApi(baseUrl, need(env, "RIG_AGENCY_TOKEN"), fetchFn);
  const roles = rolesFrom(args);
  const pat = (role: string) => (env[`KIT_TOKEN_${role.toUpperCase()}`] || "").trim();
  const bagNames = roleBagSecretNames(env);

  if (command === "mint") {
    const again = args.includes("--again");
    const existing = await root.list();
    const missing = roles.filter((role) => !pat(role));
    if (missing.length > 0) {
      throw new Error(
        `no PAT for ${missing.join(", ")} (KIT_TOKEN_<ROLE>): a child with an ` +
          `empty bag would start sessions without a forge credential`,
      );
    }
    const taken = roles.filter((role) => liveChild(existing, role));
    if (taken.length > 0 && !again) {
      throw new Error(
        `${taken.join(", ")} already ha${taken.length === 1 ? "s" : "ve"} a live child ` +
          `(rig token list); pass --again to mint another, or sync to rotate its PAT`,
      );
    }
    for (const role of roles) {
      const minted = await root.mint({
        label: childLabel(role),
        scopes: [...CHILD_SCOPES],
        agents: [roleAgentName(role)],
        copyBag: false,
      });
      for (const name of bagNames) await root.setSecret(minted.id, name, pat(role));
      err(`minted ${childLabel(role)} ${minted.id} bag=${bagNames.join(",")}`);
      out(`${roleRigTokenVar(role)}=${minted.token}`);
    }
    return;
  }

  if (command === "sync") {
    const existing = await root.list();
    let failed = 0;
    for (const role of roles) {
      const child = liveChild(existing, role);
      if (!child) {
        err(`skip ${role}: no live child (mint it first)`);
        continue;
      }
      if (!pat(role)) {
        err(`skip ${role}: KIT_TOKEN_${role.toUpperCase()} is unset`);
        failed++;
        continue;
      }
      for (const name of bagNames) await root.setSecret(child.id, name, pat(role));
      err(`synced ${childLabel(role)} ${child.id} bag=${bagNames.join(",")}`);
    }
    if (failed > 0) throw new Error(`${failed} role(s) had no PAT to sync`);
    return;
  }

  if (command === "status") {
    const existing = await root.list();
    for (const role of roles) {
      const child = liveChild(existing, role);
      out(
        child
          ? `${role} ${child.id} agents=${(child.agents ?? []).join(",")} ` +
            `secrets=${(child.secrets ?? []).join(",") || "(none)"}`
          : `${role} (no child)`,
      );
    }
    return;
  }

  throw new Error(
    "usage: rig-child-tokens.ts root | mint [ROLE…] [--again] | sync [ROLE…] | status [ROLE…]",
  );
}

if (import.meta.main) {
  runRigTokens(process.argv.slice(2), process.env).catch((error: unknown) => {
    console.error(`rig-child-tokens: ${errorMessage(error)}`);
    process.exit(1);
  });
}
