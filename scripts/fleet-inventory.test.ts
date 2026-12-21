import { describe, expect, it } from "vitest";
import { imageUrl, workspaceRoles } from "./assert-publish-freshness.ts";
import {
  classifyFleetAnswer,
  DEFAULT_HOST,
  fleetToken,
  readFleetInventory,
  registryRead,
  run,
  summarizeFleet,
  type RegistryAnswer,
  type RegistryRead,
} from "./fleet-inventory.ts";

function fixedRegistry(
  answers: Record<string, RegistryAnswer | "throw">,
): RegistryRead {
  return async (url) => {
    const role = /\/agency-([a-z-]+)\/tags\/latest$/.exec(url)?.[1] ?? "";
    const answer = answers[role] ?? { status: 200 };
    if (answer === "throw") throw new Error("getaddrinfo ENOTFOUND");
    return answer;
  };
}

describe("classifyFleetAnswer", () => {
  it("reads any 2xx as present, without needing a timestamp", () => {
    expect(classifyFleetAnswer({ status: 200 }).outcome).toBe("present");
    expect(classifyFleetAnswer({ status: 204 }).outcome).toBe("present");
  });

  it("reads 404 as missing", () => {
    const out = classifyFleetAnswer({ status: 404 });
    expect(out.outcome).toBe("missing");
    expect(out.detail).toContain("no such tag");
  });

  it("reads any other status, a missing answer or a thrown read as unreadable", () => {
    expect(classifyFleetAnswer({ status: 503 }).outcome).toBe("unreadable");
    expect(classifyFleetAnswer({ status: 302 }).outcome).toBe("unreadable");
    expect(classifyFleetAnswer({ error: "ECONNRESET" })).toEqual({
      outcome: "unreadable",
      detail: "read failed: ECONNRESET",
    });
    expect(classifyFleetAnswer(null).outcome).toBe("unreadable");
    expect(classifyFleetAnswer(undefined).outcome).toBe("unreadable");
  });
});

describe("readFleetInventory", () => {
  it("reads every role's latest at the read-back's card address and says 11/11", async () => {
    const roles = workspaceRoles();
    expect(roles).toHaveLength(11);
    const urls: string[] = [];
    const log: string[] = [];
    const inventory = await readFleetInventory({
      roles,
      readRegistry: (url) => {
        urls.push(url);
        return Promise.resolve({ status: 200 });
      },
      log: (line) => log.push(line),
    });
    expect(urls).toEqual(
      roles.map((role) => imageUrl(DEFAULT_HOST, role, "latest")),
    );
    expect(inventory.missing).toEqual([]);
    expect(inventory.unreadable).toEqual([]);
    expect(log).toEqual([]);
    expect(fleetToken(summarizeFleet(inventory))).toBe("fleet=11/11");
  });

  it("names the one missing role and prints one MISSING line", async () => {
    const log: string[] = [];
    const roles = workspaceRoles();
    const inventory = await readFleetInventory({
      roles,
      readRegistry: fixedRegistry({ developer: { status: 404 } }),
      log: (line) => log.push(line),
    });
    expect(inventory.missing).toEqual(["developer"]);
    expect(inventory.present).toHaveLength(10);
    expect(log).toEqual([
      "fleet MISSING developer@latest the registry has no such tag",
    ]);
    expect(fleetToken(summarizeFleet(inventory))).toBe("fleet=MISSING:developer");
  });

  it("keeps an unreadable role distinct from a missing one, sorted and named", async () => {
    const log: string[] = [];
    const inventory = await readFleetInventory({
      roles: ["tester", "developer", "reviewer", "janitor"],
      readRegistry: fixedRegistry({
        reviewer: { status: 503 },
        tester: "throw",
        developer: { status: 404 },
      }),
      log: (line) => log.push(line),
    });
    expect(inventory.missing).toEqual(["developer"]);
    expect(inventory.unreadable).toEqual(["reviewer", "tester"]);
    expect(log).toEqual([
      "fleet MISSING developer@latest the registry has no such tag",
      "fleet UNREADABLE reviewer@latest the registry answered 503, so the tag could not be read",
      "fleet UNREADABLE tester@latest read failed: getaddrinfo ENOTFOUND",
    ]);
    expect(fleetToken(summarizeFleet(inventory))).toBe(
      "fleet=MISSING:developer;UNREADABLE:reviewer,tester",
    );
  });

  it("counts a 2xx with no headers as present and never reads a timestamp", async () => {
    const headers: string[] = [];
    const readRegistry = registryRead(async (_url, init) => {
      const map = init?.headers;
      if (map instanceof Headers) {
        for (const [key] of map) headers.push(key);
      } else if (map && !Array.isArray(map)) {
        for (const key of Object.keys(map)) headers.push(key);
      }
      return new Response(null, { status: 200 });
    });
    const inventory = await readFleetInventory({
      roles: ["developer"],
      readRegistry,
    });
    expect(inventory.present).toEqual(["developer"]);
    // Presence only: no credential header and no header read of any kind.
    expect(headers).toEqual([]);
  });
});

describe("registryRead", () => {
  it("sends a bare HEAD with no credential headers", async () => {
    const seen: Array<{ url: string; method?: string; headers?: unknown }> = [];
    const readRegistry = registryRead(async (input, init) => {
      seen.push({
        url: String(input),
        method: init?.method,
        headers: init?.headers,
      });
      return new Response(null, { status: 200 });
    });
    const answer = await readRegistry(
      "https://repo.slopkit.dev/agents/agency-developer/tags/latest",
    );
    expect(answer).toEqual({ status: 200 });
    expect(seen).toEqual([
      {
        url: "https://repo.slopkit.dev/agents/agency-developer/tags/latest",
        method: "HEAD",
        headers: undefined,
      },
    ]);
  });

  it("turns a thrown read into an unreadable answer", async () => {
    const readRegistry = registryRead(async () => {
      throw new Error("socket hang up");
    });
    expect(await readRegistry("https://repo.example/x")).toEqual({
      error: "socket hang up",
    });
  });
});

describe("the inventory command", () => {
  it("prints one machine line and diagnostics for a missing role", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run({
      args: ["--host", "registry.example"],
      roles: ["developer", "janitor"],
      readRegistry: fixedRegistry({ janitor: { status: 404 } }),
      log: (line) => out.push(line),
      logError: (line) => err.push(line),
    });
    expect(code).toBe(0);
    expect(out).toEqual([
      "fleet-inventory fleet=MISSING:janitor missing=janitor unreadable=",
    ]);
    expect(err).toEqual([
      "fleet MISSING janitor@latest the registry has no such tag",
    ]);
  });

  it("refuses a misconfigured argument instead of guessing", async () => {
    const err: string[] = [];
    const code = await run({
      args: ["--bogus"],
      roles: ["developer"],
      readRegistry: fixedRegistry({}),
      log: () => {},
      logError: (line) => err.push(line),
    });
    expect(code).toBe(2);
    expect(err.join("\n")).toContain("unknown argument: --bogus");
  });
});
