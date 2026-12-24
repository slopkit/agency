import { describe, expect, it } from "vitest";
import {
  baoConfigFromEnv,
  baoSecretStore,
  isSecretConflict,
  envSecretStore,
  parseSecretRef,
  resolveEnvRefs,
  secretStoreFromEnv,
} from "./secrets.ts";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("parseSecretRef", () => {
  it("reads env and bao references", () => {
    expect(parseSecretRef("env://KIT_TOKEN_REVIEWER"))
      .toEqual({ scheme: "env", name: "KIT_TOKEN_REVIEWER" });
    expect(parseSecretRef("bao://tenant/acme/gitlab#token"))
      .toEqual({ scheme: "bao", path: "tenant/acme/gitlab", field: "token" });
    expect(parseSecretRef("bao://tenant/acme/model"))
      .toEqual({ scheme: "bao", path: "tenant/acme/model", field: "value" });
  });

  it("refuses anything else, a raw secret included", () => {
    for (const ref of ["glpat-abc", "env://", "env://1BAD", "bao://", "bao://a/../b", "file:///etc/x"]) {
      expect(() => parseSecretRef(ref)).toThrow(/not a secret reference/);
    }
  });
});

describe("envSecretStore", () => {
  it("reads and trims a variable; empty reads as null", async () => {
    const store = envSecretStore({ A: " x ", B: "  " });
    expect(await store.get("env://A")).toBe("x");
    expect(await store.get("env://B")).toBeNull();
    expect(await store.get("env://MISSING")).toBeNull();
    await expect(store.get("bao://a#b")).rejects.toThrow(/cannot read bao/);
  });
});

describe("baoSecretStore", () => {
  it("reads a KV v2 field with a static token", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const store = baoSecretStore(
      { address: "https://bao.test/", token: "root", namespace: "ns" },
      {
        fetch: (async (url: string, init: RequestInit) => {
          calls.push({ url, headers: init.headers as Record<string, string> });
          return json(200, { data: { data: { token: "glpat-1", other: 3 } } });
        }) as unknown as typeof fetch,
      },
    );
    expect(await store.get("bao://tenant/acme/gitlab bot#token")).toBe("glpat-1");
    expect(await store.get("bao://tenant/acme/gitlab bot#other")).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://bao.test/v1/secret/data/tenant/acme/gitlab%20bot");
    expect(calls[0]?.headers).toMatchObject({ "x-vault-token": "root", "x-vault-namespace": "ns" });
  });

  it("logs in with Kubernetes auth, caches, and re-reads after the cache window", async () => {
    let clock = 0;
    const urls: string[] = [];
    const store = baoSecretStore(
      { address: "https://bao.test", kubernetesRole: "relay", mount: "kv", cacheMs: 1000 },
      {
        now: () => clock,
        readJwt: async (path) => `jwt-from:${path}`,
        fetch: (async (url: string, init: RequestInit) => {
          urls.push(url);
          if (url.endsWith("/v1/auth/kubernetes/login")) {
            expect(JSON.parse(String(init.body))).toEqual({
              role: "relay",
              jwt: "jwt-from:/var/run/secrets/kubernetes.io/serviceaccount/token",
            });
            return json(200, { auth: { client_token: "s.1", lease_duration: 3600 } });
          }
          expect((init.headers as Record<string, string>)["x-vault-token"]).toBe("s.1");
          return json(200, { data: { data: { value: "v" } } });
        }) as unknown as typeof fetch,
      },
    );
    expect(await store.get("bao://a")).toBe("v");
    expect(await store.get("bao://a")).toBe("v");
    clock = 1500;
    expect(await store.get("bao://a")).toBe("v");
    expect(urls).toEqual([
      "https://bao.test/v1/auth/kubernetes/login",
      "https://bao.test/v1/kv/data/a",
      "https://bao.test/v1/kv/data/a",
    ]);
  });

  it("logs in again once on 403, and reads a missing secret as null", async () => {
    let logins = 0;
    let reads = 0;
    const store = baoSecretStore(
      { address: "https://bao.test", kubernetesRole: "relay" },
      {
        readJwt: async () => "jwt",
        fetch: (async (url: string) => {
          if (url.includes("/auth/")) {
            logins += 1;
            return json(200, { auth: { client_token: `s.${logins}`, lease_duration: 3600 } });
          }
          reads += 1;
          if (url.endsWith("/gone")) return json(404, {});
          return reads === 1 ? json(403, {}) : json(200, { data: { data: { value: "ok" } } });
        }) as unknown as typeof fetch,
      },
    );
    expect(await store.get("bao://x")).toBe("ok");
    expect(logins).toBe(2);
    expect(await store.get("bao://gone")).toBeNull();
  });

  it("fails without any way to authenticate", async () => {
    const store = baoSecretStore({ address: "https://bao.test" }, {
      fetch: (async () => json(200, {})) as unknown as typeof fetch,
    });
    await expect(store.get("bao://a")).rejects.toThrow(/token or a Kubernetes auth role/);
  });
});

describe("secretStoreFromEnv", () => {
  it("serves env references without OpenBao, and refuses bao ones", async () => {
    const store = secretStoreFromEnv({ T: "t" });
    expect(await store.get("env://T")).toBe("t");
    await expect(store.get("bao://a")).rejects.toThrow(/BAO_ADDR is not set/);
  });

  it("reads the OpenBao settings, Vault names included", () => {
    expect(baoConfigFromEnv({})).toBeNull();
    expect(baoConfigFromEnv({
      VAULT_ADDR: "https://v", BAO_KV_MOUNT: "kv", VAULT_K8S_ROLE: "relay",
    })).toEqual({ address: "https://v", mount: "kv", kubernetesRole: "relay" });
  });
});

describe("resolveEnvRefs", () => {
  const store = { get: (ref: string) => Promise.resolve(ref.endsWith("#missing") ? null : `v:${ref}`) };

  it("replaces bao references among the named variables and leaves the rest", async () => {
    const env: NodeJS.ProcessEnv = {
      KIT_CONSOLE_OAUTH_CLIENT_ID: "Iv1.plain",
      KIT_CONSOLE_OAUTH_CLIENT_SECRET: "bao://platform/github-app#client_secret",
      KIT_GITHUB_APP_ID: "bao://platform/github-app#app_id",
      OTHER: "bao://x#y",
    };
    expect(await resolveEnvRefs(env, store)).toEqual(["KIT_CONSOLE_OAUTH_CLIENT_SECRET", "KIT_GITHUB_APP_ID"]);
    expect(env).toEqual({
      KIT_CONSOLE_OAUTH_CLIENT_ID: "Iv1.plain",
      KIT_CONSOLE_OAUTH_CLIENT_SECRET: "v:bao://platform/github-app#client_secret",
      KIT_GITHUB_APP_ID: "v:bao://platform/github-app#app_id",
      OTHER: "bao://x#y",
    });
  });

  it("names the variable whose reference is empty or unreadable", async () => {
    await expect(resolveEnvRefs({ KIT_GITHUB_APP_SLUG: "bao://p#missing" }, store))
      .rejects.toThrow(/KIT_GITHUB_APP_SLUG: bao:\/\/p#missing is empty/);
    await expect(resolveEnvRefs({ KIT_CONSOLE_SECRET: "bao://p#x" }, { get: () => Promise.reject(new Error("down")) }))
      .rejects.toThrow(/KIT_CONSOLE_SECRET: cannot read bao:\/\/p#x: down/);
  });
});

describe("baoSecretStore.put", () => {
  it("writes one field and drops the cached read", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let stored = "old";
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === "POST") {
        stored = (JSON.parse(String(init.body)) as { data: { token: string } }).data.token;
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ data: { data: { token: stored } } }), { status: 200 });
    }) as typeof fetch;
    const store = baoSecretStore({ address: "http://bao:8200", token: "t" }, { fetch: fetchFn });
    expect(await store.get("bao://tenant/gh-acme/runtime/own#token")).toBe("old");
    await store.put!("bao://tenant/gh-acme/runtime/own#token", "new");
    expect(await store.get("bao://tenant/gh-acme/runtime/own#token")).toBe("new");
    const post = calls.find((c) => c.init?.method === "POST")!;
    expect(post.url).toBe("http://bao:8200/v1/secret/data/tenant/gh-acme/runtime/own");
    expect(JSON.parse(String(post.init?.body))).toEqual({ data: { token: "new" } });
  });

  it("refuses a blank value", async () => {
    const fetchFn = (async () => { throw new Error("no call expected"); }) as typeof fetch;
    const store = baoSecretStore({ address: "http://bao:8200", token: "t" }, { fetch: fetchFn });
    await expect(store.put!("bao://a/b#token", "  "))
      .rejects.toThrow("refusing to write an empty value to bao://a/b#token");
  });

  it("refuses env:// through secretStoreFromEnv", async () => {
    const store = secretStoreFromEnv({ BAO_ADDR: "http://bao:8200", BAO_TOKEN: "t" });
    await expect(store.put!("env://X", "v")).rejects.toThrow(/only bao:\/\//);
  });
});

describe("baoSecretStore versions", () => {
  it("writes with check-and-set and names a lost race SecretConflict", async () => {
    const sent: Array<{ url: string; body: unknown }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ errors: ["check-and-set parameter did not match the current version"] }), { status: 400 });
    }) as typeof fetch;
    const store = baoSecretStore({ address: "http://bao:8200", token: "t" }, { fetch: fetchFn });
    const err = await store.put!("bao://tenant/gh-5/runtime/shared/session#token", "v", { cas: 3 }).catch((e: unknown) => e);
    expect(isSecretConflict(err)).toBe(true);
    expect(sent[0]).toEqual({
      url: "http://bao:8200/v1/secret/data/tenant/gh-5/runtime/shared/session",
      body: { options: { cas: 3 }, data: { token: "v" } },
    });
    // Without cas a 400 is an ordinary failure.
    const plain = await store.put!("bao://a#f", "v").catch((e: unknown) => e);
    expect(isSecretConflict(plain)).toBe(false);
  });

  it("reads the version past the cache, also of a deleted latest version", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return calls === 1
        ? json(200, { data: { data: { token: "x" }, metadata: { version: 4 } } })
        : json(404, { data: { data: null, metadata: { version: 5, deletion_time: "2026-12-24T00:00:00Z" } } });
    }) as typeof fetch;
    const store = baoSecretStore({ address: "http://bao:8200", token: "t" }, { fetch: fetchFn });
    expect(await store.versioned!("bao://a#token")).toEqual({ value: "x", version: 4 });
    expect(await store.versioned!("bao://a#token")).toEqual({ value: null, version: 5 });
    expect(calls).toBe(2);
  });

  it("deletes every version through the metadata path; a missing path is fine", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method} ${url}`);
      return new Response(null, { status: seen.length === 1 ? 204 : 404 });
    }) as typeof fetch;
    const store = baoSecretStore({ address: "http://bao:8200", token: "t" }, { fetch: fetchFn });
    await store.remove!("bao://tenant/gh-acme/runtime/own#token");
    await store.remove!("bao://tenant/gh-acme/runtime/own#token");
    expect(seen).toEqual([
      "DELETE http://bao:8200/v1/secret/metadata/tenant/gh-acme/runtime/own",
      "DELETE http://bao:8200/v1/secret/metadata/tenant/gh-acme/runtime/own",
    ]);
  });
});
