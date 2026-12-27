/**
 * Where credentials live, and the references that name them.
 *
 * Nothing the relay stores holds a secret: a connection or a runtime holds a
 * reference, and a `SecretStore` resolves it when a call or a session start
 * needs the value. Values stay in memory for a short while and are never
 * written to disk.
 *
 * References:
 *
 * - `env://NAME`: the relay's own environment. A self-hosted relay configured
 *   with today's variables (`KIT_TOKEN_<ROLE>`, `KIT_WEBHOOK_TOKEN`, …) uses
 *   only these.
 * - `bao://<path>#<field>`: an OpenBao or Vault KV v2 secret under the
 *   configured mount, e.g. `bao://tenant/acme/gitlab/reviewer#token`. The
 *   field defaults to `value`.
 */
import { readFile } from "node:fs/promises";
import { errorMessage } from "../errors.ts";

export interface SecretStore {
  /** The value a reference names, or null when it is unset or empty. */
  get(ref: string): Promise<string | null>;
  /**
   * Write a value; only stores that can write have it (OpenBao). It replaces
   * the whole secret at that path: a KV v2 write makes a new version holding
   * only this field.
   */
  put?(ref: string, value: string, opts?: { cas?: number }): Promise<void>;
  /**
   * The value and its KV v2 version, read past any cache; version 0 when the
   * path was never written. With `put`'s `cas`, two writers of one path
   * (two relay replicas) cannot both win: the loser's write throws
   * `SecretConflict`.
   */
  versioned?(ref: string): Promise<{ value: string | null; version: number }>;
  /** Delete the path a reference names, every version of it (OpenBao). */
  remove?(ref: string): Promise<void>;
}

/** A `put` whose `cas` no longer names the path's current version. */
export class SecretConflict extends Error {
  override name = "SecretConflict";
}

/** Whether `err` is a `SecretConflict`, also one from another copy of this module. */
export function isSecretConflict(err: unknown): boolean {
  return err instanceof SecretConflict || (err instanceof Error && err.name === "SecretConflict");
}

export type SecretRef =
  | { scheme: "env"; name: string }
  | { scheme: "bao"; path: string; field: string };

/** Parse a reference; throws on a scheme no store serves. */
export function parseSecretRef(ref: string): SecretRef {
  const trimmed = ref.trim();
  const env = /^env:\/\/([A-Za-z_][A-Za-z0-9_]*)$/.exec(trimmed);
  if (env) return { scheme: "env", name: env[1] as string };
  const bao = /^bao:\/\/([^#]+?)\/?(?:#([A-Za-z0-9_.-]+))?$/.exec(trimmed);
  if (bao) {
    const path = (bao[1] as string).replace(/^\/+/, "");
    if (path && !path.split("/").includes("..")) {
      return { scheme: "bao", path, field: bao[2] ?? "value" };
    }
  }
  throw new Error(`not a secret reference: ${JSON.stringify(trimmed)}`);
}

/** Reads `env://` references from a process environment. */
export function envSecretStore(
  env: NodeJS.ProcessEnv = process.env,
): SecretStore {
  return {
    // `then` so a bad reference rejects like every other store's does.
    get: (ref) =>
      Promise.resolve().then(() => {
        const parsed = parseSecretRef(ref);
        if (parsed.scheme !== "env") {
          throw new Error(`env secret store cannot read ${parsed.scheme}://`);
        }
        return (env[parsed.name] ?? "").trim() || null;
      }),
  };
}

export type BaoConfig = {
  /** e.g. `https://bao.example:8200`. */
  address: string;
  /** KV v2 mount; `secret` by default. */
  mount?: string;
  /** Enterprise or OpenBao namespace, sent as `X-Vault-Namespace`. */
  namespace?: string;
  /** A static token. Wins over Kubernetes auth when both are set. */
  token?: string;
  /** Kubernetes auth: the role to log in as. */
  kubernetesRole?: string;
  /** Kubernetes auth mount; `kubernetes` by default. */
  kubernetesMount?: string;
  /** Service account token file. */
  jwtPath?: string;
  /** How long a value is reused before it is read again; 60 s by default. */
  cacheMs?: number;
};

export type BaoDeps = {
  fetch?: typeof fetch;
  readJwt?: (path: string) => Promise<string>;
  now?: () => number;
};

const SERVICE_ACCOUNT_JWT =
  "/var/run/secrets/kubernetes.io/serviceaccount/token";

/** Reads `bao://` references from an OpenBao or Vault KV v2 mount. */
export function baoSecretStore(
  config: BaoConfig,
  deps: BaoDeps = {},
): SecretStore {
  const doFetch = deps.fetch ?? fetch;
  const readJwt = deps.readJwt ??
    (async (path: string) => (await readFile(path, "utf8")).trim());
  const now = deps.now ?? Date.now;
  const address = config.address.replace(/\/+$/, "");
  const mount = (config.mount || "secret").replace(/^\/+|\/+$/g, "");
  const cacheMs = config.cacheMs ?? 60_000;
  const values = new Map<string, { at: number; data: Record<string, unknown> }>();
  let login: { token: string; until: number } | null = null;

  const headers = (token: string): Record<string, string> => ({
    "x-vault-token": token,
    ...(config.namespace ? { "x-vault-namespace": config.namespace } : {}),
  });

  async function clientToken(): Promise<string> {
    if (config.token) return config.token;
    if (login && login.until > now()) return login.token;
    if (!config.kubernetesRole) {
      throw new Error("OpenBao: set a token or a Kubernetes auth role");
    }
    const jwt = await readJwt(config.jwtPath || SERVICE_ACCOUNT_JWT);
    const authMount = (config.kubernetesMount || "kubernetes")
      .replace(/^\/+|\/+$/g, "");
    const res = await doFetch(`${address}/v1/auth/${authMount}/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.namespace ? { "x-vault-namespace": config.namespace } : {}),
      },
      body: JSON.stringify({ role: config.kubernetesRole, jwt }),
    });
    if (!res.ok) throw new Error(`OpenBao login failed: HTTP ${res.status}`);
    const body = await res.json() as {
      auth?: { client_token?: string; lease_duration?: number };
    };
    const token = body.auth?.client_token;
    if (!token) throw new Error("OpenBao login returned no token");
    // Log in again at 80% of the lease, so a long call never holds a token
    // that expires under it.
    const leaseMs = Math.max(0, (body.auth?.lease_duration ?? 0) * 1000);
    login = { token, until: now() + Math.floor(leaseMs * 0.8) };
    return token;
  }

  const dataUrl = (path: string) =>
    `${address}/v1/${mount}/data/` +
    path.split("/").map(encodeURIComponent).join("/");
  const metadataUrl = (path: string) =>
    `${address}/v1/${mount}/metadata/` +
    path.split("/").map(encodeURIComponent).join("/");

  async function send(url: string, init: RequestInit = {}): Promise<Response> {
    const go = async () =>
      doFetch(url, {
        ...init,
        headers: {
          ...headers(await clientToken()),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
    let res = await go();
    if (res.status === 403 && !config.token && login) {
      // A revoked or expired login: log in once more before giving up.
      login = null;
      res = await go();
    }
    return res;
  }

  async function read(path: string): Promise<Record<string, unknown> | null> {
    const cached = values.get(path);
    if (cached && now() - cached.at < cacheMs) return cached.data;
    const res = await send(dataUrl(path));
    if (res.status === 404) {
      values.delete(path);
      return null;
    }
    if (!res.ok) throw new Error(`OpenBao read ${path}: HTTP ${res.status}`);
    const body = await res.json() as { data?: { data?: Record<string, unknown> } };
    const data = body.data?.data ?? {};
    values.set(path, { at: now(), data });
    return data;
  }

  return {
    async get(ref) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme !== "bao") {
        throw new Error(`OpenBao secret store cannot read ${parsed.scheme}://`);
      }
      const data = await read(parsed.path);
      const value = data?.[parsed.field];
      return typeof value === "string" && value.trim() ? value.trim() : null;
    },
    async put(ref, value, opts) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme !== "bao") {
        throw new Error(`OpenBao secret store cannot write ${parsed.scheme}://`);
      }
      if (!value.trim()) {
        throw new Error(`refusing to write an empty value to ${ref}`);
      }
      const res = await send(dataUrl(parsed.path), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(opts?.cas !== undefined ? { options: { cas: opts.cas } } : {}),
          data: { [parsed.field]: value },
        }),
      });
      values.delete(parsed.path);
      if (res.status === 400 && opts?.cas !== undefined) {
        const text = await res.text().catch(() => "");
        if (/check-and-set/i.test(text)) throw new SecretConflict(`${parsed.path}: another writer changed it first`);
      }
      if (!res.ok) throw new Error(`OpenBao write ${parsed.path}: HTTP ${res.status}`);
    },
    async versioned(ref) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme !== "bao") {
        throw new Error(`OpenBao secret store cannot read ${parsed.scheme}://`);
      }
      const res = await send(dataUrl(parsed.path));
      // A deleted latest version answers 404 with its metadata: a CAS write
      // must still name that version.
      if (!res.ok && res.status !== 404) throw new Error(`OpenBao read ${parsed.path}: HTTP ${res.status}`);
      const body = await res.json().catch(() => ({})) as {
        data?: { data?: Record<string, unknown> | null; metadata?: { version?: number } };
      };
      const version = Number(body.data?.metadata?.version ?? 0) || 0;
      const raw = res.ok ? body.data?.data?.[parsed.field] : undefined;
      return { value: typeof raw === "string" && raw.trim() ? raw.trim() : null, version };
    },
    async remove(ref) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme !== "bao") {
        throw new Error(`OpenBao secret store cannot delete ${parsed.scheme}://`);
      }
      const res = await send(metadataUrl(parsed.path), { method: "DELETE" });
      values.delete(parsed.path);
      if (!res.ok && res.status !== 404) throw new Error(`OpenBao delete ${parsed.path}: HTTP ${res.status}`);
    },
  };
}

/** The OpenBao settings in an environment, or null when no address is set. */
export function baoConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): BaoConfig | null {
  const pick = (...names: string[]) =>
    names.map((n) => (env[n] ?? "").trim()).find(Boolean) || undefined;
  const address = pick("BAO_ADDR", "VAULT_ADDR");
  if (!address) return null;
  const config: BaoConfig = { address };
  const optional: Array<[keyof BaoConfig, string[]]> = [
    ["mount", ["BAO_KV_MOUNT", "VAULT_KV_MOUNT"]],
    ["namespace", ["BAO_NAMESPACE", "VAULT_NAMESPACE"]],
    ["token", ["BAO_TOKEN", "VAULT_TOKEN"]],
    ["kubernetesRole", ["BAO_K8S_ROLE", "VAULT_K8S_ROLE"]],
    ["kubernetesMount", ["BAO_K8S_MOUNT", "VAULT_K8S_MOUNT"]],
  ];
  for (const [key, names] of optional) {
    const value = pick(...names);
    if (value) (config as Record<string, unknown>)[key] = value;
  }
  return config;
}

/**
 * The relay's store: `env://` always, `bao://` when OpenBao is configured. A
 * `bao://` reference without OpenBao configured fails loudly rather than
 * reading as unset.
 */
const baoOnly = (ref: string) => `${ref} needs OpenBao, but BAO_ADDR is not set`;
function baoRef(ref: string): void {
  if (parseSecretRef(ref).scheme !== "bao") throw new Error(`${ref}: only bao:// references can be written`);
}

export function secretStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  deps: BaoDeps = {},
): SecretStore {
  const fromEnv = envSecretStore(env);
  const config = baoConfigFromEnv(env);
  const bao = config ? baoSecretStore(config, deps) : null;
  return {
    async get(ref) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme === "env") return fromEnv.get(ref);
      if (!bao) {
        throw new Error(`${ref} needs OpenBao, but BAO_ADDR is not set`);
      }
      return bao.get(ref);
    },
    async put(ref, value, opts) {
      baoRef(ref);
      if (!bao?.put) throw new Error(baoOnly(ref));
      await bao.put(ref, value, opts);
    },
    async versioned(ref) {
      baoRef(ref);
      if (!bao?.versioned) throw new Error(baoOnly(ref));
      return await bao.versioned(ref);
    },
    async remove(ref) {
      baoRef(ref);
      if (!bao?.remove) throw new Error(baoOnly(ref));
      await bao.remove(ref);
    },
  };
}

/**
 * Settings the relay reads as plain values once at start, but that a deploy
 * may give as a `bao://` reference instead: the console's OAuth client and the
 * hosted App's id and slug. Kept apart from every other name so a value that
 * happens to look like a reference is never fetched.
 */
export const RESOLVED_AT_START = [
  "KIT_CONSOLE_OAUTH_CLIENT_ID",
  "KIT_CONSOLE_OAUTH_CLIENT_SECRET",
  "KIT_CONSOLE_SECRET",
  "KIT_GITHUB_APP_ID",
  "KIT_GITHUB_APP_SLUG",
] as const;

/**
 * Replace each named variable that holds a `bao://` reference with the value
 * it names, in place. Throws, naming the variable, when a reference cannot be
 * read or names nothing: a relay that starts with a reference where its
 * client secret belongs fails every sign-in instead.
 */
export async function resolveEnvRefs(
  env: NodeJS.ProcessEnv,
  secrets: SecretStore,
  names: readonly string[] = RESOLVED_AT_START,
): Promise<string[]> {
  const resolved: string[] = [];
  for (const name of names) {
    const raw = (env[name] ?? "").trim();
    if (!raw.startsWith("bao://")) continue;
    let value: string | null;
    try {
      value = await secrets.get(raw);
    } catch (error) {
      throw new Error(
        `${name}: cannot read ${raw}: ${errorMessage(error)}`,
      );
    }
    if (!value) throw new Error(`${name}: ${raw} is empty or missing`);
    env[name] = value;
    resolved.push(name);
  }
  return resolved;
}
