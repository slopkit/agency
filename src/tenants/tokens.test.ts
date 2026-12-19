import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SecretStore } from "./secrets.ts";
import { tokenProvider } from "./tokens.ts";
import type { ForgeConnection } from "./types.ts";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function store(values: Record<string, string>): SecretStore {
  return {
    get: (ref) => {
      const value = values[ref];
      return value === undefined
        ? Promise.reject(new Error(`missing ${ref}`))
        : Promise.resolve(value);
    },
  };
}

const gitlab: ForgeConnection = {
  id: "gl",
  tenantId: "t",
  forge: "gitlab",
  apiUrl: "https://gitlab.example/api/v4",
  webUrl: "https://gitlab.example",
  identityMode: "per-role",
  roles: { reviewer: { username: "rev", tokenRef: "env://REV" } },
  service: { tokenRef: "env://SVC" },
  webhookSecretRef: "env://HOOK",
};

describe("tokenProvider", () => {
  it("reads stored tokens", async () => {
    const tokens = tokenProvider(
      gitlab,
      store({ "env://REV": "r", "env://SVC": "s", "env://HOOK": "h" }),
    );
    expect(await tokens.forRole("reviewer")).toBe("r");
    expect(await tokens.forRole("planner")).toBeNull();
    expect(await tokens.service()).toBe("s");
    expect(await tokens.webhookSecret()).toBe("h");
  });

  it("mints a GitHub App installation token per repository and caches it", async () => {
    const minted: string[] = [];
    const fetchFn = ((input: string) => {
      const path = new URL(input).pathname;
      if (path === "/repos/acme/app/installation") {
        return Promise.resolve(Response.json({ id: 9 }));
      }
      if (path === "/app/installations/9/access_tokens") {
        minted.push(path);
        return Promise.resolve(Response.json(
          { token: `inst${minted.length}`, expires_at: "2099-01-01T00:00:00Z" },
          { status: 201 },
        ));
      }
      return Promise.resolve(new Response("no", { status: 404 }));
    }) as unknown as typeof fetch;
    const { service: _service, ...base } = gitlab;
    const conn: ForgeConnection = {
      ...base,
      forge: "github",
      apiUrl: "https://api.github.com",
      webUrl: "https://github.com",
      identityMode: "single",
      shared: { username: "agency[bot]", tokenRef: "env://KEY", appId: "42" },
    };
    const tokens = tokenProvider(conn, store({ "env://KEY": privateKey }), {
      fetchFn,
    });
    expect(await tokens.forRole("reviewer", "acme/app")).toBe("inst1");
    expect(await tokens.service("acme/app")).toBe("inst1");
    expect(minted).toHaveLength(1);
    await expect(tokens.forRole("reviewer")).rejects.toThrow(/repository is needed/);
  });
});
