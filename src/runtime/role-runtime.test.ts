import { describe, expect, it } from "vitest";
import type { AcpSocket, AcpSocketFactory } from "./acp-prompt.ts";
import { roleRuntimeClient } from "./role-runtime.ts";

type Call = { method: string; path: string; auth: string | null };

/**
 * A runtime that knows which sessions each bearer may see: `own` maps a token
 * to the session names it created; the administrative token sees all of them.
 */
function fakeRuntime(own: Record<string, string[]>, admin = "admin") {
  const calls: Call[] = [];
  const sessions = Object.values(own).flat();
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("authorization");
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path: url.pathname, auth });
    const bearer = auth?.replace(/^Bearer /, "") ?? "";
    const visible = bearer === admin ? sessions : own[bearer] ?? [];
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const byName = /^\/v1\/sessions\/by-name\/(.+)$/.exec(url.pathname);
    if (byName) {
      const name = decodeURIComponent(byName[1]!);
      return visible.includes(name)
        ? json(200, { id: `id-${name}`, name, agent: "agency-developer", status: "idle" })
        : json(404, { error: "not found" });
    }
    const resume = /^\/v1\/sessions\/id-(.+)\/resume$/.exec(url.pathname);
    if (resume) {
      const name = decodeURIComponent(resume[1]!);
      return visible.includes(name)
        ? json(200, { id: `id-${name}`, name, agent: "agency-developer", status: "running" })
        : json(404, { error: "not found" });
    }
    if (url.pathname === "/v1/sessions" && method === "POST") {
      if (bearer !== admin && !(bearer in own)) return json(401, {});
      const body = JSON.parse(String(init?.body)) as { name: string; agent: string };
      return json(201, { id: `id-${body.name}`, ...body, status: "creating" });
    }
    if (url.pathname === "/v1/sessions" && method === "GET") {
      return bearer === admin ? json(200, { sessions: [] }) : json(401, {});
    }
    if (url.pathname.endsWith("/acp") && method === "POST") {
      return bearer === admin
        ? json(200, { result: { stopReason: "end_turn", updates: [] } })
        : json(401, {});
    }
    if (method === "DELETE") return bearer === admin ? new Response(null, { status: 204 }) : json(401, {});
    return json(404, {});
  }) as typeof fetch;

  const prompts: Array<{ token: string; sessionId: string }> = [];
  const socket: AcpSocketFactory = (_url, init) => {
    const token = init.headers.authorization!.replace(/^Bearer /, "");
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const emit = (type: string, event: unknown) =>
      (listeners.get(type) ?? []).forEach((l) => l(event));
    queueMicrotask(() => emit("open", {}));
    return {
      send(data: string) {
        const m = JSON.parse(data) as { id: number; method: string; params: { sessionId: string } };
        queueMicrotask(() => {
          if (m.method === "initialize") {
            emit("message", { data: JSON.stringify({ id: m.id, result: {} }) });
            return;
          }
          const name = m.params.sessionId.replace(/^id-/, "");
          prompts.push({ token, sessionId: m.params.sessionId });
          const reply = (own[token] ?? []).includes(name)
            ? { id: m.id, result: { stopReason: "end_turn" } }
            : { id: m.id, error: { code: -32602, message: `unknown session ${m.params.sessionId}` } };
          emit("message", { data: JSON.stringify(reply) });
        });
      },
      close() {},
      addEventListener(type: string, listener: (e: unknown) => void) {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
    } as AcpSocket;
  };
  return { fetch: fetchFn, socket, calls, prompts };
}

const BASE = { RIG_RUNTIME_URL: "https://rig.example" };

describe("roleRuntimeClient", () => {
  it("is the administrative client for a role without a child token", async () => {
    const rt = fakeRuntime({});
    const client = roleRuntimeClient(
      "developer",
      { ...BASE, RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv,
      { fetch: rt.fetch },
    );
    await client.create({ name: "agency-1-2-developer", agent: "agency-developer" });
    expect(rt.calls[0]).toMatchObject({ method: "POST", auth: "Bearer admin" });
  });

  it("creates, reads, resumes and prompts as the child token", async () => {
    const rt = fakeRuntime({ "jwt-dev": ["agency-1-2-developer"] });
    const client = roleRuntimeClient(
      "developer",
      { ...BASE, RIG_TOKEN_DEVELOPER: "jwt-dev" } as NodeJS.ProcessEnv,
      { fetch: rt.fetch, socket: rt.socket },
    );
    await client.create({ name: "agency-1-2-developer", agent: "agency-developer" });
    const found = await client.getByName("agency-1-2-developer");
    await client.resume(found!.id);
    await client.prompt(found!, "wake");
    expect(rt.calls.map((c) => c.auth)).toEqual([
      "Bearer jwt-dev",
      "Bearer jwt-dev",
      "Bearer jwt-dev",
    ]);
    expect(rt.prompts).toEqual([{ token: "jwt-dev", sessionId: "id-agency-1-2-developer" }]);
  });

  it("falls back to the administrative token for a session made before the child", async () => {
    const rt = fakeRuntime({ "jwt-dev": [], legacy: ["agency-1-2-developer"] });
    const client = roleRuntimeClient(
      "developer",
      { ...BASE, RIG_TOKEN_DEVELOPER: "jwt-dev", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv,
      { fetch: rt.fetch, socket: rt.socket },
    );
    const found = await client.getByName("agency-1-2-developer");
    expect(found?.id).toBe("id-agency-1-2-developer");
    await client.resume(found!.id);
    await client.prompt(found!, "wake");
    expect(rt.calls.map((c) => `${c.method} ${c.path} ${c.auth}`)).toEqual([
      "GET /v1/sessions/by-name/agency-1-2-developer Bearer jwt-dev",
      "GET /v1/sessions/by-name/agency-1-2-developer Bearer admin",
      "POST /v1/sessions/id-agency-1-2-developer/resume Bearer jwt-dev",
      "POST /v1/sessions/id-agency-1-2-developer/resume Bearer admin",
      "POST /v1/sessions/id-agency-1-2-developer/acp Bearer admin",
    ]);
  });

  it("without the administrative token, a legacy session is absent", async () => {
    const rt = fakeRuntime({ "jwt-dev": [], legacy: ["agency-1-2-developer"] });
    const client = roleRuntimeClient(
      "developer",
      { ...BASE, RIG_TOKEN_DEVELOPER: "jwt-dev" } as NodeJS.ProcessEnv,
      { fetch: rt.fetch, socket: rt.socket },
    );
    expect(await client.getByName("agency-1-2-developer")).toBeNull();
    await expect(client.prompt({ id: "id-agency-1-2-developer" }, "wake"))
      .rejects.toThrow(/unknown session/);
  });

  it("lists and deletes with the administrative token only", async () => {
    const rt = fakeRuntime({ "jwt-dev": ["agency-1-2-developer"] });
    const withAdmin = roleRuntimeClient(
      "developer",
      { ...BASE, RIG_TOKEN_DEVELOPER: "jwt-dev", RIG_RUNTIME_TOKEN: "admin" } as NodeJS.ProcessEnv,
      { fetch: rt.fetch },
    );
    await withAdmin.list();
    await withAdmin.delete("id-agency-1-2-developer");
    expect(rt.calls.map((c) => c.auth)).toEqual(["Bearer admin", "Bearer admin"]);

    const childOnly = roleRuntimeClient(
      "developer",
      { ...BASE, RIG_TOKEN_DEVELOPER: "jwt-dev" } as NodeJS.ProcessEnv,
      { fetch: rt.fetch },
    );
    await expect(childOnly.delete("id-x")).rejects.toThrow(
      /needs the administrative RIG_RUNTIME_TOKEN: RIG_TOKEN_DEVELOPER is a child token/,
    );
  });

  it("needs RIG_RUNTIME_URL beside a child token", () => {
    expect(() =>
      roleRuntimeClient("developer", { RIG_TOKEN_DEVELOPER: "jwt" } as NodeJS.ProcessEnv)
    ).toThrow(/RIG_RUNTIME_URL is required with RIG_TOKEN_DEVELOPER/);
  });
});
