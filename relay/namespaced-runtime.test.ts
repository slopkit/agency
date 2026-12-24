import { describe, expect, it } from "vitest";
import type { RuntimeApi, TriggerInput } from "./dispatch.ts";
import { namespacedRuntime } from "./env-deps.ts";
import { plainName, sessionNamespace } from "../src/runtime/session-namespace.ts";

function fake() {
  const sessions = [
    { id: "a", name: "gh-1.agency-steward-2026-12-23", agent: "agency-steward", status: "idle" },
    { id: "b", name: "gh-2.agency-steward-2026-12-23", agent: "agency-steward", status: "idle" },
  ];
  const asked: string[] = [];
  const triggered: TriggerInput[] = [];
  const client: RuntimeApi = {
    getByName: async (name) => {
      asked.push(name);
      return sessions.find((s) => s.name === name) ?? null;
    },
    list: async () => sessions,
    create: async (input) => ({ id: "c", name: input.name, agent: input.agent, status: "creating" }),
    prompt: async () => undefined,
    resume: async (id) => sessions.find((s) => s.id === id)!,
    delete: async () => undefined,
    trigger: async (input) => {
      triggered.push(input);
      return { ok: true, status: 202, session: input.sessionName };
    },
  };
  return { client, asked, triggered };
}

describe("namespacedRuntime", () => {
  it("keeps one tenant's names apart from another's on a shared runtime", async () => {
    const { client, asked, triggered } = fake();
    const one = namespacedRuntime("gh-1", client);
    expect(await one.getByName("agency-steward-2026-12-23")).toMatchObject({ id: "a", name: "agency-steward-2026-12-23" });
    expect(asked).toEqual(["gh-1.agency-steward-2026-12-23"]);
    expect((await one.list()).map((s) => s.id)).toEqual(["a"]);
    expect(await one.create({ agent: "x", name: "agency-1-2-reviewer" })).toMatchObject({ name: "agency-1-2-reviewer" });
    const result = await one.trigger({ agent: "agency-reviewer", sessionName: "agency-1-2-reviewer", payload: {} });
    expect(triggered[0]?.sessionName).toBe("gh-1.agency-1-2-reviewer");
    expect(result.session).toBe("agency-1-2-reviewer");
  });

  it("changes nothing without a namespace", () => {
    const { client } = fake();
    expect(namespacedRuntime(undefined, client)).toBe(client);
    expect(plainName(undefined, "x")).toBe("x");
  });

  it("refuses a namespace a name cannot carry", () => {
    expect(() => sessionNamespace({ KIT_SESSION_NAMESPACE: "Bad.NS" })).toThrow();
    expect(sessionNamespace({})).toBeUndefined();
  });
});
