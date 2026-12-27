import type { IncomingMessage, ServerResponse } from "node:http";
import type { RuntimeSession } from "@slopkit/runtime-client";
import type {
  CreateSessionInputWithEnv,
  RuntimeApi,
  TriggerInput,
} from "./dispatch.ts";
import {
  createRelayObservability,
  setRelayObservability,
} from "./observability.ts";
import { resetJanitorSweeps } from "./server.ts";

export function session(
  partial: Partial<RuntimeSession> & Pick<RuntimeSession, "id" | "name">,
): RuntimeSession {
  return {
    agent: "repo.slopkit.dev/agency-developer:latest",
    status: "running",
    ...partial,
  };
}

export function mockRuntimeClient(existing: RuntimeSession[] = []): {
  client: RuntimeApi;
  created: CreateSessionInputWithEnv[];
  prompted: Array<{ id: string; prompt: string }>;
  triggered: TriggerInput[];
  deleted: string[];
  resumed: string[];
  getByName: string[];
  listCalls: number;
  order: string[];
} {
  const byName = new Map(
    existing.filter((s) => s.name).map((s) => [s.name as string, s]),
  );
  const created: CreateSessionInputWithEnv[] = [];
  const prompted: Array<{ id: string; prompt: string }> = [];
  const triggered: TriggerInput[] = [];
  const deleted: string[] = [];
  const resumed: string[] = [];
  const getByName: string[] = [];
  const order: string[] = [];
  const counters = { listCalls: 0 };

  const client = {
    getByName(name: string) {
      getByName.push(name);
      order.push("getByName");
      return Promise.resolve(byName.get(name) ?? null);
    },
    list() {
      counters.listCalls += 1;
      order.push("list");
      return Promise.resolve([...byName.values()]);
    },
    create(input: CreateSessionInputWithEnv) {
      created.push(input);
      order.push("create");
      const next = session({
        id: `sess-${created.length}`,
        name: input.name,
        agent: input.agent,
        status: "running",
      });
      if (input.name) byName.set(input.name, next);
      return Promise.resolve(next);
    },
    prompt(s: RuntimeSession, prompt: string) {
      prompted.push({ id: s.id, prompt });
      order.push("prompt");
      return Promise.resolve();
    },
    resume(id: string) {
      resumed.push(id);
      order.push("resume");
      const found = [...byName.values()].find((s) => s.id === id);
      if (!found) return Promise.reject(new Error(`resume ${id}: not found`));
      const next = { ...found, status: "idle" };
      if (next.name) byName.set(next.name, next);
      return Promise.resolve(next);
    },
    trigger(input: TriggerInput) {
      triggered.push(input);
      order.push("trigger");
      return Promise.resolve({
        ok: true,
        status: 202,
        session: input.sessionName,
      });
    },
    delete(id: string) {
      deleted.push(id);
      order.push("delete");
      for (const [name, s] of byName) {
        if (s.id === id || name === id) byName.delete(name);
      }
      return Promise.resolve();
    },
  } as RuntimeApi;

  return {
    client,
    created,
    prompted,
    triggered,
    deleted,
    resumed,
    getByName,
    order,
    get listCalls() {
      return counters.listCalls;
    },
  };
}

export function mockReqRes(
  body: unknown,
  method = "POST",
  url = "/hooks/gitlab",
  headers: Record<string, string> = {},
): {
  req: IncomingMessage;
  done: Promise<{ status: number; body: string; headers: Record<string, string> }>;
  res: ServerResponse;
} {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const req = {
    method,
    url,
    headers,
    on(event: string, cb: (arg?: Buffer) => void) {
      if (event === "data") {
        queueMicrotask(() => cb(Buffer.from(payload)));
      }
      if (event === "end") {
        queueMicrotask(() => cb());
      }
      return req;
    },
  } as unknown as IncomingMessage;

  let resolveDone!: (v: {
    status: number;
    body: string;
    headers: Record<string, string>;
  }) => void;
  const done = new Promise<{
    status: number;
    body: string;
    headers: Record<string, string>;
  }>((resolve) => {
    resolveDone = resolve;
  });
  const state = {
    status: 0,
    body: "",
    headers: {} as Record<string, string>,
  };
  const res = {
    headersSent: false,
    writeHead(status: number, headerMap?: Record<string, string>) {
      // Mirror Node: a second writeHead after end() is a real error, not a
      // silent no-op (a matched MR subscription acks in the subscription branch
      // and must not ack again on the agent path).
      if (res.headersSent) {
        throw Object.assign(new Error("Cannot write headers after they are sent"),
          { code: "ERR_HTTP_HEADERS_SENT" });
      }
      state.status = status;
      // Set-Cookie is recorded too, so a test sees exactly what the browser
      // would.
      if (headerMap) state.headers = { ...headerMap };
      return res;
    },
    end(chunk?: string) {
      state.body = chunk ?? "";
      res.headersSent = true;
      resolveDone({
        status: state.status,
        body: state.body,
        headers: state.headers,
      });
      return res;
    },
  } as unknown as ServerResponse & { headersSent: boolean };

  return { req, res, done };
}

/**
 * Reset the relay's process-wide state between cases: `persisted: null` (not
 * the bare ring, whose `persisted` is undefined) so the first handler to run
 * builds its own ring instead of reusing one left behind by an earlier file.
 */
export function resetRelayState(): void {
  setRelayObservability(createRelayObservability({ persisted: null }));
  resetJanitorSweeps();
}
