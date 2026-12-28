import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChangeEvent,
  CiEvent,
  EventChange,
  ForgeEvent,
  NoteEvent,
} from "../../src/forge/events.ts";
import type { OperatorActor } from "../../src/relay/operator-identity.ts";
import { createLabelWakeGate } from "../../src/relay/forge-lane.ts";
import type { AgentWork } from "../../src/relay/types.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";
import type { DispatchDeps } from "../dispatch.ts";
import { MISSING_RUNTIME } from "../env-deps.ts";
import { buildSplitModeMessage } from "../../src/relay/split-message.ts";
import { resetJanitorSweeps } from "../server.ts";
import { dispatchAgentEvent } from "./dispatcher.ts";
import { createDispatchClosure } from "./shared.ts";
import type { AgentDispatchInput } from "./types.ts";

const IN_PROGRESS_LABELS = ["kit::task", "status::in-progress"];

function runtimeDeps(): DispatchDeps {
  return { client: {} as DispatchDeps["client"] };
}

function ciEvent(overrides: Partial<CiEvent> = {}): CiEvent {
  return {
    kind: "ci",
    hostKind: "pipeline",
    repo: { id: "42", path: "group/project" },
    runId: 900,
    status: "failed",
    ref: "refs/merge-requests/12/head",
    url: "https://gitlab.example/group/project/-/pipelines/900",
    changeNumber: 12,
    ...overrides,
  };
}

const GITLAB_CONNECTION: ForgeConnection = {
  id: "env",
  tenantId: "env",
  forge: "gitlab",
  apiUrl: "https://gitlab.example/api/v4",
  webUrl: "https://gitlab.example",
  identityMode: "single",
  shared: { username: "agency[bot]", tokenRef: "env://GITLAB_TOKEN" },
};

const GITHUB_CONNECTION: ForgeConnection = {
  ...GITLAB_CONNECTION,
  id: "acme",
  tenantId: "acme",
  forge: "github",
  apiUrl: "https://api.github.com",
  webUrl: "https://github.com",
};

const PER_ROLE_CONNECTION: ForgeConnection = {
  id: "gh-roles",
  tenantId: "acme",
  forge: "github",
  apiUrl: "https://api.github.com",
  webUrl: "https://github.com",
  identityMode: "per-role",
  service: { username: "agency[bot]", tokenRef: "bao://t/acme/app#key" },
  roles: {
    reviewer: {
      username: "agency-reviewer[bot]",
      tokenRef: "bao://t/acme/reviewer#key",
    },
  },
};

function makeInput(overrides: Partial<AgentDispatchInput> = {}) {
  const dispatched: AgentWork[] = [];
  const cap = overrides.ciCapNotified ?? new Set<string>();
  const readMr = overrides.readMr ?? vi.fn(async () => ({
    id: 7712,
    labels: IN_PROGRESS_LABELS,
    state: "open",
  }));
  const readMrPipelines = overrides.readMrPipelines ??
    vi.fn(async () => [{ status: "failed" }]);
  const dispatch = overrides.dispatch ??
    vi.fn(async (work: AgentWork) => {
      dispatched.push(work);
    });
  const fetchPrevNote = overrides.fetchPrevNote ??
    vi.fn(async () => null as string | null);
  const isOperatorActor = overrides.isOperatorActor ??
    vi.fn(async () => false);
  const writeMrLabels = overrides.writeMrLabels ?? vi.fn(async () => {});
  const markColdStart = overrides.markColdStart ?? vi.fn(async () => {});
  const input: AgentDispatchInput = {
    projectId: "42",
    projectPath: "group/project",
    apiToken: "token",
    dispatchDeps: runtimeDeps(),
    connection: GITLAB_CONNECTION,
    gitlabUrl: "https://gitlab.example",
    defaultBranch: "main",
    readMr,
    readMrPipelines,
    dispatch,
    fetchPrevNote,
    isOperatorActor,
    writeMrLabels,
    markColdStart,
    ...overrides,
    ciCapNotified: cap,
  };
  return {
    input,
    cap,
    dispatched,
    readMr,
    readMrPipelines,
    dispatch,
    fetchPrevNote,
    isOperatorActor,
    writeMrLabels,
    markColdStart,
  };
}

function noteChange(overrides: Partial<EventChange> = {}): EventChange {
  return {
    number: 12,
    id: 7712,
    title: "Fix the thing",
    state: "open",
    labels: ["kit::task", "status::ready"],
    url: "https://gitlab.example/group/project/-/merge_requests/12",
    ...overrides,
  };
}

function noteEvent(overrides: Partial<NoteEvent> = {}): NoteEvent {
  return {
    kind: "note",
    hostKind: "note",
    repo: { id: "42", path: "group/project", defaultBranch: "main" },
    actor: { username: "alice" },
    note: { id: 10, body: "@agency developer please look", system: false },
    change: noteChange(),
    ...overrides,
  };
}

function changeEvent(
  action: string,
  overrides: Partial<ChangeEvent> = {},
): ChangeEvent {
  return {
    kind: "change",
    hostKind: "merge_request",
    repo: { id: "42", path: "group/project", defaultBranch: "main" },
    actor: { username: "alice" },
    action,
    change: {
      number: 12,
      id: 7712,
      title: "Fix the thing",
      state: "open",
      labels: ["kit::task", "status::draft"],
      url: "https://gitlab.example/group/project/-/merge_requests/12",
    },
    labelDelta: { added: [], removed: [] },
    ...overrides,
  };
}

describe("agent webhook dispatcher — CI handler", () => {
  it("wakes the developer to merge on a green deploy-approved pipeline", async () => {
    const { input, dispatched } = makeInput({
      readMr: vi.fn(async () => ({
        id: 7712,
        labels: ["kit::task", "status::deploy-approved"],
        state: "open",
      })),
      readMrPipelines: vi.fn(async () => [{ status: "success" }]),
    });
    const result = await dispatchAgentEvent(
      ciEvent({ status: "success" }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      role: "developer",
      reason: "ci_green",
      mode: "agent",
      pipelineResult: true,
      message:
        "MR !12 pipeline is green and the MR is deploy-approved. Call `mr_merge` now. If it refuses, say why in one note and stop.",
    });
  });

  it("wakes the developer on a failed pipeline", async () => {
    const { input, dispatched } = makeInput();
    const result = await dispatchAgentEvent(ciEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched).toEqual([{
      projectId: "42",
      projectPath: "group/project",
      mrIid: 12,
      mrId: 7712,
      role: "developer",
      mode: "agent",
      message:
        "MR !12 pipeline failed. Fix it, push, and wait: you will be woken again on the next result. If the failure is not yours to fix, call `mr_ask_human` with one note.",
      reason: "ci_failed",
      pipelineResult: true,
    }]);
  });

  it("treats a failed pipeline list read as no failures", async () => {
    const { input, dispatched } = makeInput({
      readMrPipelines: vi.fn(async () => {
        throw new Error("pipelines unavailable");
      }),
    });
    const result = await dispatchAgentEvent(ciEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched[0]?.reason).toBe("ci_failed");
    expect(dispatched[0]?.message).toContain("pipeline failed");
  });

  it("wakes once at the failure cap with the cap message and records the MR", async () => {
    const { input, cap, dispatched } = makeInput({
      readMrPipelines: vi.fn(async () => [
        { status: "failed" },
        { status: "failed" },
        { status: "failed" },
      ]),
    });
    const result = await dispatchAgentEvent(ciEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched[0]).toMatchObject({
      role: "developer",
      reason: "ci_failed_cap",
      message:
        "MR !12 has failed CI 3 times in a row without merging. Do not attempt another fix. Call `mr_ask_human` with what keeps failing and stop; a human answer opens a fresh budget.",
    });
    expect(cap.has("42:12")).toBe(true);
  });

  it("does not wake a second time for a merge request already at the cap", async () => {
    const { input, cap, dispatch } = makeInput({
      readMrPipelines: vi.fn(async () => [
        { status: "failed" },
        { status: "failed" },
        { status: "failed" },
      ]),
    });
    expect(await dispatchAgentEvent(ciEvent(), input)).toEqual({ dispatched: 1 });
    expect(await dispatchAgentEvent(ciEvent(), input)).toEqual({ dispatched: 0 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(cap.size).toBe(1);
  });

  it("keeps a separate cap wake for another merge request", async () => {
    const { input, cap, dispatch } = makeInput({
      readMr: vi.fn(async (opts) => ({
        id: 7700 + opts.mrIid,
        labels: IN_PROGRESS_LABELS,
        state: "open",
      })),
      readMrPipelines: vi.fn(async () => [
        { status: "failed" },
        { status: "failed" },
        { status: "failed" },
      ]),
    });
    expect(await dispatchAgentEvent(ciEvent(), input)).toEqual({ dispatched: 1 });
    expect(
      await dispatchAgentEvent(ciEvent({ changeNumber: 13 }), input),
    ).toEqual({ dispatched: 1 });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(cap.has("42:12")).toBe(true);
    expect(cap.has("42:13")).toBe(true);
  });

  it("records no cap entry for a failure wake below the cap", async () => {
    const { input, cap } = makeInput();
    expect(await dispatchAgentEvent(ciEvent(), input)).toEqual({ dispatched: 1 });
    expect(cap.size).toBe(0);
  });

  it("records no cap entry when the pipeline wakes nobody", async () => {
    const { input, cap, dispatch } = makeInput({
      readMr: vi.fn(async () => ({
        id: 7712,
        labels: ["kit::task", "status::ready-for-review"],
        state: "open",
      })),
      readMrPipelines: vi.fn(async () => [{ status: "success" }]),
    });
    expect(
      await dispatchAgentEvent(ciEvent({ status: "success" }), input),
    ).toEqual({ dispatched: 0 });
    expect(dispatch).not.toHaveBeenCalled();
    expect(cap.size).toBe(0);
  });

  it("leaves the cap recorded when a cap wake's dispatch fails", async () => {
    const { input, cap } = makeInput({
      readMrPipelines: vi.fn(async () => [
        { status: "failed" },
        { status: "failed" },
        { status: "failed" },
      ]),
      dispatch: vi.fn(async () => {
        throw new Error("runtime down");
      }),
    });
    await expect(dispatchAgentEvent(ciEvent(), input)).rejects.toThrow(
      "runtime down",
    );
    expect(cap.has("42:12")).toBe(true);
  });

  it("gives two handler instances sharing one cap set one cap wake", async () => {
    const shared = new Set<string>();
    const pipelines = vi.fn(async () => [
      { status: "failed" },
      { status: "failed" },
      { status: "failed" },
    ]);
    const first = makeInput({ ciCapNotified: shared, readMrPipelines: pipelines });
    const second = makeInput({ ciCapNotified: shared, readMrPipelines: pipelines });
    expect(await dispatchAgentEvent(ciEvent(), first.input)).toEqual({
      dispatched: 1,
    });
    expect(await dispatchAgentEvent(ciEvent(), second.input)).toEqual({
      dispatched: 0,
    });
    expect(first.dispatch).toHaveBeenCalledTimes(1);
    expect(second.dispatch).not.toHaveBeenCalled();
    expect(shared.has("42:12")).toBe(true);
  });

  it("lets two handler instances with independent cap sets each arm their own", async () => {
    const pipelines = vi.fn(async () => [
      { status: "failed" },
      { status: "failed" },
      { status: "failed" },
    ]);
    const first = makeInput({ readMrPipelines: pipelines });
    const second = makeInput({ readMrPipelines: pipelines });
    expect(await dispatchAgentEvent(ciEvent(), first.input)).toEqual({
      dispatched: 1,
    });
    expect(await dispatchAgentEvent(ciEvent(), second.input)).toEqual({
      dispatched: 1,
    });
    expect(first.cap.has("42:12")).toBe(true);
    expect(second.cap.has("42:12")).toBe(true);
  });

  it("returns null with no reader call without a merge request id", async () => {
    const { input, readMr, readMrPipelines, dispatch } = makeInput();
    expect(
      await dispatchAgentEvent(ciEvent({ changeNumber: null }), input),
    ).toBeNull();
    expect(readMr).not.toHaveBeenCalled();
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns null with no reader call without a pipeline status", async () => {
    const { input, readMr, readMrPipelines, dispatch } = makeInput();
    expect(await dispatchAgentEvent(ciEvent({ status: "" }), input)).toBeNull();
    expect(readMr).not.toHaveBeenCalled();
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns null with no reader call without a token", async () => {
    const { input, readMr, readMrPipelines, dispatch } = makeInput({
      apiToken: "",
    });
    expect(await dispatchAgentEvent(ciEvent(), input)).toBeNull();
    expect(readMr).not.toHaveBeenCalled();
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns missingRuntime with no reader call when the relay has no runtime", async () => {
    const { input, readMr, readMrPipelines, dispatch } = makeInput({
      dispatchDeps: null,
    });
    expect(await dispatchAgentEvent(ciEvent(), input)).toEqual({
      dispatched: 0,
      error: MISSING_RUNTIME,
    });
    expect(readMr).not.toHaveBeenCalled();
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns null when the merge request read finds nothing", async () => {
    const readMr = vi.fn(async () => null);
    const { input, readMrPipelines, dispatch } = makeInput({ readMr });
    expect(await dispatchAgentEvent(ciEvent(), input)).toBeNull();
    expect(readMr).toHaveBeenCalledTimes(1);
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rejects when the merge request read rejects", async () => {
    const readMr = vi.fn(async () => {
      throw new Error("merge request read failed");
    });
    const { input, readMrPipelines, dispatch } = makeInput({ readMr });
    await expect(dispatchAgentEvent(ciEvent(), input)).rejects.toThrow(
      "merge request read failed",
    );
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns null with no side effect for an unknown event kind", async () => {
    const { input, readMr, readMrPipelines, dispatch, cap } = makeInput();
    const event: ForgeEvent = { kind: "other", hostKind: "unrelated", repo: null };
    expect(await dispatchAgentEvent(event, input)).toBeNull();
    expect(readMr).not.toHaveBeenCalled();
    expect(readMrPipelines).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(cap.size).toBe(0);
  });

  it("prepends the subscription line to a subscribed agent wake", async () => {
    const { input, dispatched } = makeInput({
      subscriptionLine: "Subscribed by @maintainer.",
    });
    expect(await dispatchAgentEvent(ciEvent(), input)).toEqual({ dispatched: 1 });
    expect(dispatched[0]?.message).toBe(
      "Subscribed by @maintainer.\n\n" +
        "MR !12 pipeline failed. Fix it, push, and wait: you will be woken again on the next result. If the failure is not yours to fix, call `mr_ask_human` with one note.",
    );
  });
});

describe("agent webhook dispatcher — note handler", () => {
  it("ignores a system note", async () => {
    const { input, dispatch, readMr, fetchPrevNote } = makeInput();
    const result = await dispatchAgentEvent(
      noteEvent({
        note: { id: 10, body: "@agency developer assigned", system: true },
      }),
      input,
    );
    expect(result).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(readMr).not.toHaveBeenCalled();
    expect(fetchPrevNote).not.toHaveBeenCalled();
  });

  it("ignores a person's note with no write access", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { input, dispatch, fetchPrevNote } = makeInput();
    const result = await dispatchAgentEvent(
      noteEvent({ authorCanWrite: false }),
      input,
    );
    expect(result).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(log.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      "relay: note ignored project=42 mr=!12 user=alice (no write access)",
    );
    log.mockRestore();
  });

  it("drops a bot note naming no role before the runtime check and any read", async () => {
    const { input, dispatch, isOperatorActor, fetchPrevNote, readMr } =
      makeInput({ dispatchDeps: null });
    const result = await dispatchAgentEvent(
      noteEvent({
        actor: { id: 7, username: "agency[bot]" },
        note: { id: 10, body: "just looking", system: false },
      }),
      input,
    );
    expect(result).toBeNull();
    expect(isOperatorActor).not.toHaveBeenCalled();
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(readMr).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("drops a bot note naming only the operator before the runtime check", async () => {
    const { input, dispatch, isOperatorActor, fetchPrevNote } = makeInput({
      dispatchDeps: null,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        actor: { id: 7, username: "agency[bot]" },
        note: { id: 10, body: "@agency operator restart", system: false },
      }),
      input,
    );
    expect(result).toBeNull();
    expect(isOperatorActor).not.toHaveBeenCalled();
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("checks the runtime before the identity read on a bot role request", async () => {
    const { input, dispatch, isOperatorActor, fetchPrevNote } = makeInput({
      dispatchDeps: null,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        actor: { id: 7, username: "agency[bot]" },
        note: { id: 10, body: "@agency developer restart", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(isOperatorActor).not.toHaveBeenCalled();
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("wakes only the named non-operator roles of an operator request by user id", async () => {
    const isOperatorActor = vi.fn(async (user: OperatorActor) =>
      user?.id === 7
    );
    const { input, dispatch, dispatched, readMr, fetchPrevNote, writeMrLabels } =
      makeInput({
        connection: GITHUB_CONNECTION,
        isOperatorActor,
        fetchPrevNote: vi.fn(async () => "agency-reviewer[bot]"),
      });
    const result = await dispatchAgentEvent(
      noteEvent({
        actor: { id: 7, username: "agency[bot]" },
        note: {
          id: 10,
          body: "@agency developer @agency operator please look",
          system: false,
        },
        change: noteChange({ labels: ["kit::task"] }),
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(isOperatorActor).toHaveBeenCalledWith({
      id: 7,
      username: "agency[bot]",
    });
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(readMr).not.toHaveBeenCalled();
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatched[0]).toMatchObject({
      role: "developer",
      reason: "operator_note",
      requestedByOperator: true,
    });
  });

  it("returns null for a bot role request from another bot id", async () => {
    const isOperatorActor = vi.fn(async (user: OperatorActor) =>
      user?.id === 7
    );
    const { input, dispatch, fetchPrevNote } = makeInput({ isOperatorActor });
    const result = await dispatchAgentEvent(
      noteEvent({
        actor: { id: 99, username: "agency[bot]" },
        note: { id: 10, body: "@agency developer restart", system: false },
      }),
      input,
    );
    expect(result).toBeNull();
    expect(isOperatorActor).toHaveBeenCalledTimes(1);
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("leaves human::question open and writes no lane labels on an operator note", async () => {
    const isOperatorActor = vi.fn(async (user: OperatorActor) =>
      user?.id === 7
    );
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task", "human::question"],
      state: "open",
    }));
    const { input, dispatch, dispatched, writeMrLabels } = makeInput({
      connection: GITHUB_CONNECTION,
      isOperatorActor,
      readMr,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        actor: { id: 7, username: "agency[bot]" },
        note: { id: 10, body: "@agency developer again", system: false },
        change: noteChange({ labels: ["kit::task", "human::question"] }),
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(readMr).not.toHaveBeenCalled();
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatched[0]).toMatchObject({
      role: "developer",
      reason: "operator_note",
    });
  });

  it("clears human::question before dispatching a person's reply", async () => {
    const order: string[] = [];
    const readMr = vi.fn(async () => {
      order.push("readMr");
      return {
        id: 7712,
        labels: ["kit::task", "status::ready", "human::question"],
        state: "open",
      };
    });
    const writeMrLabels = vi.fn(async () => {
      order.push("writeMrLabels");
    });
    const dispatch = vi.fn(async (work: AgentWork) => {
      order.push(`dispatch:${work.role}`);
    });
    const { input } = makeInput({ readMr, writeMrLabels, dispatch });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({
          labels: ["kit::task", "status::ready", "human::question"],
        }),
        note: { id: 10, body: "here is the answer", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(order).toEqual(["readMr", "writeMrLabels", "dispatch:developer"]);
    expect(writeMrLabels).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 12,
      labels: ["kit::task", "status::ready"],
      token: "token",
    });
  });

  it("still dispatches when clearing human::question fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task", "status::ready", "human::question"],
      state: "open",
    }));
    const writeMrLabels = vi.fn(async () => {
      throw new Error("label write failed");
    });
    const { input, dispatch } = makeInput({ readMr, writeMrLabels });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({
          labels: ["kit::task", "status::ready", "human::question"],
        }),
        note: { id: 10, body: "here is the answer", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(error.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      "relay: human question label not cleared project=42 mr=!12 (label write failed)",
    );
    error.mockRestore();
  });

  it("reads the previous note by current note id and resolves its kit author as a role", async () => {
    const fetchPrevNote = vi.fn(async () => ({
      author: "agency-reviewer[bot]",
      body: "look",
    }));
    const { input, dispatched } = makeInput({
      connection: PER_ROLE_CONNECTION,
      fetchPrevNote,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({ labels: ["kit::task"] }),
        note: { id: 10, body: "answered", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(fetchPrevNote).toHaveBeenCalledWith({
      gitlabUrl: "https://gitlab.example",
      projectId: "42",
      token: "token",
      mrIid: 12,
      currentNoteId: 10,
    });
    expect(dispatched[0]).toMatchObject({
      role: "reviewer",
      reason: "human_note",
    });
  });

  it.each(["merged", "closed"] as const)(
    "ignores the state role on a %s change",
    async (state) => {
      const { input, dispatch } = makeInput();
      const result = await dispatchAgentEvent(
        noteEvent({
          change: noteChange({ state }),
          note: { id: 10, body: "thanks", system: false },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 0 });
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it("returns a dispatched count of 0 when no role is named", async () => {
    const { input, dispatch } = makeInput();
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({ labels: ["bug"] }),
        note: { id: 10, body: "any updates?", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns missingRuntime before any read or side effect on a merge-request note", async () => {
    const {
      input,
      readMr,
      writeMrLabels,
      fetchPrevNote,
      isOperatorActor,
      dispatch,
    } = makeInput({ dispatchDeps: null });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({
          labels: ["kit::task", "status::ready", "human::question"],
        }),
        note: { id: 10, body: "here is the answer", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(readMr).not.toHaveBeenCalled();
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(fetchPrevNote).not.toHaveBeenCalled();
    expect(isOperatorActor).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("puts a GitHub summon on the lane and admits the state through the shared gate", async () => {
    const gate = createLabelWakeGate({ windowMs: 60_000 });
    const admit = vi.spyOn(gate, "admit");
    const { input, writeMrLabels, dispatched } = makeInput({
      connection: GITHUB_CONNECTION,
      labelWakes: gate,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({ labels: ["kit::task"] }),
        note: { id: 10, body: "@agency developer build this", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(admit).toHaveBeenCalledWith("42:12", ["kit::task", "status::ready"]);
    expect(writeMrLabels).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 12,
      labels: ["kit::task", "status::ready"],
      token: "token",
    });
    expect(dispatched[0]).toMatchObject({
      role: "developer",
      reason: "human_note",
    });
    // The delivery that follows, settling on the adopted state, is refused.
    expect(gate.admit("42:12", ["kit::task", "status::ready"])).toBe(false);
  });

  it("admits the lane state before the write, logs a failed write and still dispatches", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const order: string[] = [];
    const gate = {
      admit: vi.fn(() => {
        order.push("admit");
        return true;
      }),
    };
    const writeMrLabels = vi.fn(async () => {
      order.push("write");
      throw new Error("label write failed");
    });
    const dispatch = vi.fn(async () => {
      order.push("dispatch");
    });
    const { input } = makeInput({
      connection: GITHUB_CONNECTION,
      labelWakes: gate,
      writeMrLabels,
      dispatch,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({ labels: ["kit::task"] }),
        note: { id: 10, body: "@agency developer build this", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(order).toEqual(["admit", "write", "dispatch"]);
    expect(error.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
      "relay: lane labels failed project=42 mr=!12: label write failed",
    );
    error.mockRestore();
  });

  it("writes no lane labels for a GitLab note", async () => {
    const gate = { admit: vi.fn(() => true) };
    const { input, writeMrLabels } = makeInput({ labelWakes: gate });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({ labels: ["kit::task"] }),
        note: { id: 10, body: "@agency developer build this", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(gate.admit).not.toHaveBeenCalled();
  });

  it("writes no lane labels when the change already has a status", async () => {
    const gate = { admit: vi.fn(() => true) };
    const { input, writeMrLabels } = makeInput({
      connection: GITHUB_CONNECTION,
      labelWakes: gate,
    });
    const result = await dispatchAgentEvent(
      noteEvent({
        change: noteChange({ labels: ["kit::task", "status::ready"] }),
        note: { id: 10, body: "@agency developer build this", system: false },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(gate.admit).not.toHaveBeenCalled();
  });

  describe("issue summon", () => {
    const issueEvent = (overrides: Partial<NoteEvent> = {}) =>
      noteEvent({
        change: undefined,
        issueNumber: 7,
        note: { id: 11, body: "@agency developer build this", system: false },
        ...overrides,
      });

    it("opens the lane change and dispatches nobody", async () => {
      const openIssueLane = vi.fn(async () => ({
        action: "opened" as const,
        number: 4,
        url: "https://gitlab.example/group/project/-/merge_requests/4",
        kind: "task" as const,
      }));
      const { input, dispatch } = makeInput({ openIssueLane });
      const result = await dispatchAgentEvent(issueEvent(), input);
      expect(result).toEqual({ dispatched: 0 });
      expect(openIssueLane).toHaveBeenCalledWith({
        projectId: "42",
        issueNumber: 7,
        role: "developer",
        defaultBranch: "main",
        actor: "alice",
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("returns null for a system issue note", async () => {
      const openIssueLane = vi.fn(async () => ({ action: "closed" as const }));
      const { input } = makeInput({ openIssueLane });
      const result = await dispatchAgentEvent(
        issueEvent({
          note: { id: 11, body: "@agency developer", system: true },
        }),
        input,
      );
      expect(result).toBeNull();
      expect(openIssueLane).not.toHaveBeenCalled();
    });

    it("returns null for a bot issue summon", async () => {
      const openIssueLane = vi.fn(async () => ({ action: "closed" as const }));
      const { input } = makeInput({ openIssueLane });
      const result = await dispatchAgentEvent(
        issueEvent({ actor: { username: "agency[bot]" } }),
        input,
      );
      expect(result).toBeNull();
      expect(openIssueLane).not.toHaveBeenCalled();
    });

    it("ignores a no-write issue summon", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const openIssueLane = vi.fn(async () => ({ action: "closed" as const }));
      const { input } = makeInput({ openIssueLane });
      const result = await dispatchAgentEvent(
        issueEvent({ authorCanWrite: false }),
        input,
      );
      expect(result).toBeNull();
      expect(openIssueLane).not.toHaveBeenCalled();
      expect(log.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
        "relay: issue summon ignored project=42 issue=#7 user=alice (no write access)",
      );
      log.mockRestore();
    });

    it("returns null when the issue note names no role", async () => {
      const openIssueLane = vi.fn(async () => ({ action: "closed" as const }));
      const { input } = makeInput({ openIssueLane });
      const result = await dispatchAgentEvent(
        issueEvent({ note: { id: 11, body: "hello", system: false } }),
        input,
      );
      expect(result).toBeNull();
      expect(openIssueLane).not.toHaveBeenCalled();
    });

    it("returns missingRuntime before opening the lane without a runtime", async () => {
      const openIssueLane = vi.fn(async () => ({ action: "closed" as const }));
      const { input } = makeInput({ dispatchDeps: null, openIssueLane });
      const result = await dispatchAgentEvent(issueEvent(), input);
      expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
      expect(openIssueLane).not.toHaveBeenCalled();
    });

    it("returns null when no lane opener is wired", async () => {
      const { input } = makeInput({ openIssueLane: undefined });
      const result = await dispatchAgentEvent(issueEvent(), input);
      expect(result).toBeNull();
    });
  });
});

function spyLogs() {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  return {
    lines: () => log.mock.calls.map((call) => String(call[0])),
    errors: () => error.mock.calls.map((call) => String(call[0])),
    restore: () => {
      log.mockRestore();
      error.mockRestore();
    },
  };
}

describe("agent webhook dispatcher — open handler", () => {
  it("wakes every role except the acting one for a bot opener", async () => {
    const logs = spyLogs();
    try {
      const { input, dispatch, dispatched } = makeInput({
        connection: PER_ROLE_CONNECTION,
      });
      const result = await dispatchAgentEvent(
        changeEvent("open", {
          actor: { username: "agency-reviewer[bot]" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready"],
            url: "https://gitlab.example/group/project/-/merge_requests/12",
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatched[0]).toMatchObject({
        role: "developer",
        reason: "mr_opened",
        mode: "agent",
        message: "MR !12 opened by agency-reviewer[bot]",
      });
      expect(logs.lines()).toContain(
        "relay: mr open project=42 mr=!12 roles=developer (actor=agency-reviewer[bot])",
      );
    } finally {
      logs.restore();
    }
  });

  it("wakes nobody when the bot opener acts for the state role", async () => {
    const logs = spyLogs();
    try {
      const { input, dispatch } = makeInput({
        connection: PER_ROLE_CONNECTION,
      });
      const result = await dispatchAgentEvent(
        changeEvent("open", {
          actor: { username: "agency-reviewer[bot]" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready-for-review"],
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 0 });
      expect(dispatch).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr open project=42 mr=!12 roles=(none) (actor=agency-reviewer[bot])",
      );
    } finally {
      logs.restore();
    }
  });

  it("writes status::draft for a human opener on a statusless kit change and stops", async () => {
    const logs = spyLogs();
    try {
      const { input, dispatch, writeMrLabels } = makeInput();
      const result = await dispatchAgentEvent(
        changeEvent("open", {
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task"],
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 0 });
      expect(dispatch).not.toHaveBeenCalled();
      expect(writeMrLabels).toHaveBeenCalledWith({
        projectId: "42",
        mrIid: 12,
        labels: ["kit::task", "status::draft"],
        token: "token",
      });
      expect(logs.lines()).toContain(
        "relay: mr open by alice added status::draft project=42 mr=!12",
      );
    } finally {
      logs.restore();
    }
  });

  it("wakes the state role for a human opener on a change with a status", async () => {
    const logs = spyLogs();
    try {
      const { input, dispatch, dispatched, writeMrLabels } = makeInput();
      const result = await dispatchAgentEvent(
        changeEvent("open", {
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::draft"],
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatched[0]).toMatchObject({
        role: "planner",
        reason: "mr_opened",
        message:
          "MR !12 opened by alice with kit::task and status::draft",
      });
      expect(writeMrLabels).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr open by human project=42 mr=!12 role=planner",
      );
    } finally {
      logs.restore();
    }
  });

  it("returns null without writing for a human opener with no token on a statusless kit change", async () => {
    const { input, dispatch, writeMrLabels } = makeInput({ apiToken: "" });
    const result = await dispatchAgentEvent(
      changeEvent("open", {
        actor: { username: "alice" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task"],
        },
      }),
      input,
    );
    expect(result).toBeNull();
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("dispatches nobody when a human opener's labels resolve no state role", async () => {
    const { input, dispatch, writeMrLabels } = makeInput();
    const result = await dispatchAgentEvent(
      changeEvent("open", {
        actor: { username: "alice" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task", "status::blocked"],
        },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0 });
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns null for a human opener with no kit kind", async () => {
    const { input, dispatch, writeMrLabels } = makeInput();
    const result = await dispatchAgentEvent(
      changeEvent("open", {
        actor: { username: "alice" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["status::draft"],
        },
      }),
      input,
    );
    expect(result).toBeNull();
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns missingRuntime before writing for a human opener with a kit kind", async () => {
    const { input, dispatch, writeMrLabels } = makeInput({
      dispatchDeps: null,
    });
    const result = await dispatchAgentEvent(
      changeEvent("open", {
        actor: { username: "alice" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task"],
        },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(writeMrLabels).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns missingRuntime for a bot opener after the GitHub coalesce check", async () => {
    const { input, dispatch } = makeInput({ dispatchDeps: null });
    const result = await dispatchAgentEvent(
      changeEvent("open", {
        actor: { username: "agency-reviewer[bot]" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task", "status::ready"],
        },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("coalesces a GitHub open before the bot/human split and the runtime check", async () => {
    const logs = spyLogs();
    try {
      const gate = createLabelWakeGate({ windowMs: 60_000 });
      const labels = ["kit::task", "status::ready"];
      expect(gate.admit("42:12", labels)).toBe(true);
      const { input, dispatch } = makeInput({
        connection: GITHUB_CONNECTION,
        labelWakes: gate,
        dispatchDeps: null,
      });
      const result = await dispatchAgentEvent(
        changeEvent("open", {
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels,
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 0 });
      expect(dispatch).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr open coalesced project=42 mr=!12 labels=kit::task,status::ready",
      );
    } finally {
      logs.restore();
    }
  });

  it("logs the change-entry line once before any side effect", async () => {
    const order: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      order.push(`log:${String(args[0])}`);
    });
    try {
      const writeMrLabels = vi.fn(async () => {
        order.push("write");
      });
      const { input, dispatch } = makeInput({ writeMrLabels });
      await dispatchAgentEvent(
        changeEvent("open", {
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task"],
          },
        }),
        input,
      );
      const entry =
        "log:relay: mr project=42 mr=!12 action=open labels=kit::task";
      expect(order.filter((line) => line === entry)).toHaveLength(1);
      expect(order[0]).toBe(entry);
      expect(order.indexOf("write")).toBeGreaterThan(0);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

describe("agent webhook dispatcher — update handler", () => {
  it("returns null before the runtime check when no kit, status or question changed", async () => {
    const logs = spyLogs();
    try {
      const { input, readMr, dispatch } = makeInput({ dispatchDeps: null });
      const result = await dispatchAgentEvent(
        changeEvent("update", {
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready"],
          },
          labelDelta: { added: ["bug"], removed: [] },
        }),
        input,
      );
      expect(result).toBeNull();
      expect(readMr).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr update ignored (no kit/status/human question change) project=42 mr=!12",
      );
    } finally {
      logs.restore();
    }
  });

  it("returns null for a machine actor clearing its own human::question with no kit or status change", async () => {
    const logs = spyLogs();
    try {
      const { input, dispatch } = makeInput();
      const result = await dispatchAgentEvent(
        changeEvent("update", {
          actor: { username: "agency[bot]" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready"],
          },
          labelDelta: { added: [], removed: ["human::question"] },
        }),
        input,
      );
      expect(result).toBeNull();
      expect(dispatch).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr update ignored (no kit/status/human question change) project=42 mr=!12",
      );
    } finally {
      logs.restore();
    }
  });

  it("skips an own working state for a machine actor only", async () => {
    const logs = spyLogs();
    try {
      const labelSet = ["kit::task", "status::in-progress"];
      const machine = makeInput();
      const skipped = await dispatchAgentEvent(
        changeEvent("update", {
          actor: { username: "agency[bot]" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: labelSet,
          },
          labelDelta: { added: ["status::in-progress"], removed: [] },
        }),
        machine.input,
      );
      expect(skipped).toEqual({ dispatched: 0 });
      expect(machine.dispatch).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr label update is the role's own status::in-progress project=42 mr=!12 (actor=agency[bot])",
      );

      const person = makeInput();
      const woken = await dispatchAgentEvent(
        changeEvent("update", {
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: labelSet,
          },
          labelDelta: { added: ["status::in-progress"], removed: [] },
        }),
        person.input,
      );
      expect(woken).toEqual({ dispatched: 1 });
      expect(person.dispatched[0]).toMatchObject({
        role: "developer",
        reason: "label_update",
        message: "MR !12 kit/status labels updated",
      });
    } finally {
      logs.restore();
    }
  });

  it("wakes the state role with the answered-question message", async () => {
    const { input, dispatch, dispatched } = makeInput();
    const result = await dispatchAgentEvent(
      changeEvent("update", {
        actor: { username: "alice" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task", "status::ready"],
        },
        labelDelta: { added: [], removed: ["human::question"] },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatched[0]).toMatchObject({
      role: "developer",
      reason: "human_question_answered",
      message:
        "MR !12 human::question cleared — a human answered. Read their reply and continue.",
    });
  });

  it("tailors the wake message to the state for the state role", async () => {
    const labels = ["kit::task", "status::testing-done"];
    const { input, dispatched } = makeInput();
    const result = await dispatchAgentEvent(
      changeEvent("update", {
        actor: { username: "alice" },
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels,
        },
        labelDelta: { added: ["status::testing-done"], removed: ["status::testing"] },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched[0]).toMatchObject({
      role: "documenter",
      reason: "label_update",
    });
    expect(dispatched[0]?.message).toContain(
      "MR !12 is tested (`status::testing-done`)",
    );
    expect(dispatched[0]?.message).toContain("persona-documenter");
  });

  it("shares one label-wake gate across two GitHub label-update deliveries", async () => {
    const gate = createLabelWakeGate({ windowMs: 60_000 });
    const settled = ["kit::task", "status::ready-for-review"];
    const { input, dispatch, dispatched } = makeInput({
      connection: GITHUB_CONNECTION,
      labelWakes: gate,
      readMr: vi.fn(async () => ({
        id: 7712,
        labels: settled,
        state: "open",
      })),
    });
    const event = changeEvent("update", {
      hostKind: "pull_request.labeled",
      actor: { username: "alice" },
      change: {
        number: 12,
        id: 7712,
        title: "Fix the thing",
        state: "open",
        labels: settled,
      },
      labelDelta: { added: ["status::ready-for-review"], removed: [] },
    });
    expect(await dispatchAgentEvent(event, input)).toEqual({ dispatched: 1 });
    expect(await dispatchAgentEvent(event, input)).toEqual({ dispatched: 0 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatched[0]?.role).toBe("reviewer");
  });

  it("shares one gate between a GitHub open and its label update", async () => {
    const logs = spyLogs();
    try {
      const gate = createLabelWakeGate({ windowMs: 60_000 });
      const labels = ["kit::task", "status::ready"];
      const { input, dispatch, dispatched } = makeInput({
        connection: GITHUB_CONNECTION,
        labelWakes: gate,
        readMr: vi.fn(async () => ({
          id: 7712,
          labels,
          state: "open",
        })),
      });
      expect(
        await dispatchAgentEvent(
          changeEvent("open", {
            actor: { username: "alice" },
            change: {
              number: 12,
              id: 7712,
              title: "Fix the thing",
              state: "open",
              labels,
            },
          }),
          input,
        ),
      ).toEqual({ dispatched: 1 });
      expect(
        await dispatchAgentEvent(
          changeEvent("update", {
            hostKind: "pull_request.labeled",
            actor: { username: "alice" },
            change: {
              number: 12,
              id: 7712,
              title: "Fix the thing",
              state: "open",
              labels,
            },
            labelDelta: { added: ["status::ready"], removed: [] },
          }),
          input,
        ),
      ).toEqual({ dispatched: 0 });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatched[0]?.role).toBe("developer");
      expect(logs.lines()).toContain(
        "relay: mr label update coalesced project=42 mr=!12 labels=kit::task,status::ready",
      );
    } finally {
      logs.restore();
    }
  });

  it("refuses a GitHub label update after a note adopted the same lane state", async () => {
    const gate = createLabelWakeGate({ windowMs: 60_000 });
    const { input, dispatch, dispatched } = makeInput({
      connection: GITHUB_CONNECTION,
      labelWakes: gate,
      readMr: vi.fn(async () => ({
        id: 7712,
        labels: ["kit::task", "status::ready"],
        state: "open",
      })),
    });
    expect(
      await dispatchAgentEvent(
        noteEvent({
          change: noteChange({ labels: ["kit::task"] }),
          note: { id: 10, body: "@agency developer build this", system: false },
        }),
        input,
      ),
    ).toEqual({ dispatched: 1 });
    expect(dispatched[0]?.role).toBe("developer");
    expect(
      await dispatchAgentEvent(
        changeEvent("update", {
          hostKind: "pull_request.labeled",
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready"],
          },
          labelDelta: { added: ["status::ready"], removed: [] },
        }),
        input,
      ),
    ).toEqual({ dispatched: 0 });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("falls back to payload labels when the settled-label read fails", async () => {
    const logs = spyLogs();
    try {
      const gate = createLabelWakeGate({ windowMs: 60_000 });
      const { input, dispatch } = makeInput({
        connection: GITHUB_CONNECTION,
        labelWakes: gate,
        readMr: vi.fn(async () => {
          throw new Error("read failed");
        }),
      });
      const result = await dispatchAgentEvent(
        changeEvent("update", {
          hostKind: "pull_request.labeled",
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready-for-review"],
          },
          labelDelta: { added: ["status::ready-for-review"], removed: [] },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(logs.errors()).toContain(
        "relay: label read failed project=42 mr=!12: read failed",
      );
    } finally {
      logs.restore();
    }
  });

  it("returns missingRuntime after the ignored-check and before the settled-label read", async () => {
    const gate = { admit: vi.fn(() => true) };
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task", "status::ready"],
      state: "open",
    }));
    const { input, dispatch } = makeInput({
      dispatchDeps: null,
      labelWakes: gate,
      readMr,
    });
    const result = await dispatchAgentEvent(
      changeEvent("update", {
        hostKind: "pull_request.labeled",
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task", "status::ready"],
        },
        labelDelta: { added: ["status::ready"], removed: [] },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(readMr).not.toHaveBeenCalled();
    expect(gate.admit).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("coalesces after the runtime check and before the own-working-state skip", async () => {
    const logs = spyLogs();
    try {
      const labels = ["kit::task", "status::in-progress"];
      const gate = createLabelWakeGate({ windowMs: 60_000 });
      expect(gate.admit("42:12", labels)).toBe(true);
      const { input, dispatch } = makeInput({
        connection: GITHUB_CONNECTION,
        labelWakes: gate,
        readMr: vi.fn(async () => ({
          id: 7712,
          labels,
          state: "open",
        })),
      });
      const result = await dispatchAgentEvent(
        changeEvent("update", {
          hostKind: "pull_request.labeled",
          actor: { username: "agency[bot]" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels,
          },
          labelDelta: { added: ["status::in-progress"], removed: [] },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 0 });
      expect(dispatch).not.toHaveBeenCalled();
      expect(logs.lines()).toContain(
        "relay: mr label update coalesced project=42 mr=!12 labels=kit::task,status::in-progress",
      );
      expect(
        logs.lines().some((line) => line.includes("is the role's own")),
      ).toBe(false);
    } finally {
      logs.restore();
    }
  });

  it("logs the change-entry line once before any side effect", async () => {
    const order: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      order.push(`log:${String(args[0])}`);
    });
    try {
      const dispatch = vi.fn(async (work: AgentWork) => {
        order.push(`dispatch:${work.role}`);
      });
      const { input } = makeInput({ dispatch });
      await dispatchAgentEvent(
        changeEvent("update", {
          actor: { username: "alice" },
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task", "status::ready"],
          },
          labelDelta: { added: ["status::ready"], removed: [] },
        }),
        input,
      );
      const entry =
        "log:relay: mr project=42 mr=!12 action=update labels=kit::task,status::ready";
      expect(order.filter((line) => line === entry)).toHaveLength(1);
      expect(order[0]).toBe(entry);
      expect(order).toContain("dispatch:developer");
    } finally {
      log.mockRestore();
    }
  });

  it("returns null for a change action it does not handle after printing the entry line", async () => {
    const logs = spyLogs();
    try {
      const { input, readMr, dispatch } = makeInput();
      const result = await dispatchAgentEvent(
        changeEvent("assigned", {
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "open",
            labels: ["kit::task"],
          },
          labelDelta: { added: [], removed: [] },
        }),
        input,
      );
      expect(result).toBeNull();
      expect(readMr).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      const entry =
        "relay: mr project=42 mr=!12 action=assigned labels=kit::task";
      expect(logs.lines().filter((line) => line === entry)).toHaveLength(1);
    } finally {
      logs.restore();
    }
  });
});

function reopenEvent(overrides: Partial<ChangeEvent> = {}): ChangeEvent {
  return changeEvent("reopen", {
    change: {
      number: 12,
      id: 7712,
      title: "Fix the thing",
      state: "open",
      labels: ["kit::task", "status::ready"],
    },
    ...overrides,
  });
}

function closeEvent(overrides: Partial<ChangeEvent> = {}): ChangeEvent {
  return changeEvent("close", {
    change: {
      number: 12,
      id: 7712,
      title: "Fix the thing",
      state: "closed",
      labels: ["kit::task", "status::ready"],
    },
    ...overrides,
  });
}

function mergeEvent(
  labels: string[],
  overrides: Partial<ChangeEvent> = {},
): ChangeEvent {
  return changeEvent("merge", {
    change: {
      number: 12,
      id: 7712,
      title: "Fix the thing",
      state: "merged",
      labels,
      sourceBranch: "feature/thing",
    },
    ...overrides,
  });
}

/** A runtime client whose session create succeeds, so a sweep can report ran. */
function sweepClient(): DispatchDeps["client"] {
  return {
    getByName: vi.fn(async () => null),
    list: vi.fn(async () => []),
    create: vi.fn(async (input: { name?: string }) => ({
      id: "sess-sweep",
      name: input.name ?? "agency-janitor-42-2026-12-28",
      agent: "agency-janitor",
      status: "running",
    })),
    prompt: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  } as unknown as DispatchDeps["client"];
}

const MERGE_SWEEP_ENV = { KIT_TOKEN_JANITOR: "janitor-pat" };

describe("agent webhook dispatcher — reopen handler", () => {
  it("marks the cold-start hint, prints the entry line first and dispatches nobody", async () => {
    const order: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      order.push(`log:${String(args[0])}`);
    });
    try {
      const markColdStart = vi.fn(async (projectId: string, mrIid: number) => {
        order.push(`mark:${projectId}:${mrIid}`);
      });
      const { input, dispatch } = makeInput({ markColdStart });
      const result = await dispatchAgentEvent(reopenEvent(), input);
      expect(result).toEqual({ dispatched: 0 });
      expect(markColdStart).toHaveBeenCalledWith("42", 12);
      expect(dispatch).not.toHaveBeenCalled();
      expect(order).toEqual([
        "log:relay: mr project=42 mr=!12 action=reopen labels=kit::task,status::ready",
        "mark:42:12",
        "log:relay: cold-start hint project=42 mr=!12",
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("marks the hint without a runtime and still returns 0", async () => {
    const { input, dispatch, markColdStart } = makeInput({ dispatchDeps: null });
    const result = await dispatchAgentEvent(reopenEvent(), input);
    expect(result).toEqual({ dispatched: 0 });
    expect(markColdStart).toHaveBeenCalledWith("42", 12);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("agent webhook dispatcher — close handler", () => {
  it("wipes the sessions with mr_closed and returns 1", async () => {
    const order: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      order.push(`log:${String(args[0])}`);
    });
    try {
      const dispatch = vi.fn(async (work: AgentWork) => {
        order.push(`dispatch:${work.role}`);
      });
      const { input } = makeInput({ dispatch });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatch).toHaveBeenCalledWith({
        projectId: "42",
        projectPath: "group/project",
        mrIid: 12,
        mrId: 7712,
        role: "wipe",
        mode: "wipe",
        message: "",
        reason: "mr_closed",
        mrNotOpenAtWake: true,
      }, expect.anything());
      const entry =
        "log:relay: mr project=42 mr=!12 action=close labels=kit::task,status::ready";
      expect(order.filter((line) => line === entry)).toHaveLength(1);
      expect(order[0]).toBe(entry);
      expect(order).toContain("dispatch:wipe");
    } finally {
      log.mockRestore();
    }
  });

  it("returns missingRuntime without wiping when the relay has no runtime", async () => {
    const { input, dispatch } = makeInput({ dispatchDeps: null });
    const result = await dispatchAgentEvent(closeEvent(), input);
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("clears no label on a close", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task", "status::ready"],
      state: "closed",
    }));
    const writeMrLabels = vi.fn(async () => {});
    const { input, dispatch } = makeInput({ readMr, writeMrLabels });
    const result = await dispatchAgentEvent(closeEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(readMr).not.toHaveBeenCalled();
    expect(writeMrLabels).not.toHaveBeenCalled();
  });
});

describe("agent webhook dispatcher — merge handler", () => {
  beforeEach(() => {
    resetJanitorSweeps();
  });

  it("clears terminal labels and closes the task lane issue above the missing-runtime return", async () => {
    const order: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      order.push(`log:${String(args[0])}`);
    });
    try {
      const readMr = vi.fn(async () => {
        order.push("readMr");
        return {
          id: 7712,
          labels: ["kit::task", "status::ready"],
          state: "merged",
        };
      });
      const writeMrLabels = vi.fn(async () => {
        order.push("writeMrLabels");
      });
      const closeIssueLane = vi.fn(async () => {
        order.push("closeIssueLane");
        return "closed" as const;
      });
      const readOpenJanitorMrs = vi.fn(async () => []);
      const { input, dispatch } = makeInput({
        dispatchDeps: null,
        readMr,
        writeMrLabels,
        closeIssueLane,
        readOpenJanitorMrs,
      });
      const result = await dispatchAgentEvent(
        mergeEvent(["kit::task", "status::ready"], {
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "merged",
            labels: ["kit::task", "status::ready"],
            sourceBranch: "plan/issue-3",
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
      expect(writeMrLabels).toHaveBeenCalledWith({
        projectId: "42",
        mrIid: 12,
        labels: ["kit::task"],
        token: "token",
      });
      expect(closeIssueLane).toHaveBeenCalledWith({
        projectId: "42",
        issueNumber: 3,
        changeNumber: 12,
      });
      expect(dispatch).not.toHaveBeenCalled();
      expect(readOpenJanitorMrs).not.toHaveBeenCalled();
      const entry =
        "log:relay: mr project=42 mr=!12 action=merge labels=kit::task,status::ready";
      expect(order.filter((line) => line === entry)).toHaveLength(1);
      expect(order[0]).toBe(entry);
      expect(order.indexOf("readMr")).toBeGreaterThan(0);
      expect(order.indexOf("writeMrLabels")).toBeGreaterThan(
        order.indexOf("readMr"),
      );
      expect(order.indexOf("closeIssueLane")).toBeGreaterThan(
        order.indexOf("writeMrLabels"),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("logs a failed label write and still delivers the merge", async () => {
    const logs = spyLogs();
    try {
      const readMr = vi.fn(async () => ({
        id: 7712,
        labels: ["kit::task", "status::ready"],
        state: "merged",
      }));
      const writeMrLabels = vi.fn(async () => {
        throw new Error("boom");
      });
      const { input, dispatched } = makeInput({ readMr, writeMrLabels });
      const result = await dispatchAgentEvent(
        mergeEvent(["kit::task", "status::ready"]),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched[0]).toMatchObject({
        role: "wipe",
        mode: "wipe",
        reason: "mr_merged",
      });
      expect(logs.errors()).toContain(
        "relay: merge live-work labels not cleared project=42 mr=!12 (boom)",
      );
    } finally {
      logs.restore();
    }
  });

  it("clears no label without an API token", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task", "status::ready"],
      state: "merged",
    }));
    const writeMrLabels = vi.fn(async () => {});
    const { input, dispatch } = makeInput({
      apiToken: "",
      readMr,
      writeMrLabels,
    });
    const result = await dispatchAgentEvent(
      mergeEvent(["kit::task", "status::ready"]),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(readMr).not.toHaveBeenCalled();
    expect(writeMrLabels).not.toHaveBeenCalled();
  });

  it("clears no label when the event's change is not merged", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task", "status::ready"],
      state: "open",
    }));
    const writeMrLabels = vi.fn(async () => {});
    const { input, dispatch } = makeInput({ readMr, writeMrLabels });
    const result = await dispatchAgentEvent(
      mergeEvent(["kit::task", "status::ready"], {
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "open",
          labels: ["kit::task", "status::ready"],
        },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(readMr).not.toHaveBeenCalled();
    expect(writeMrLabels).not.toHaveBeenCalled();
  });

  it("closes the task lane issue only for a kit::task lane branch", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task"],
      state: "merged",
    }));
    const closeIssueLane = vi.fn(async () => "closed" as const);
    const { input } = makeInput({ readMr, closeIssueLane });
    await dispatchAgentEvent(
      mergeEvent(["kit::task"], {
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "merged",
          labels: ["kit::task"],
          sourceBranch: "plan/issue-3",
        },
      }),
      input,
    );
    expect(closeIssueLane).toHaveBeenCalledTimes(1);
    await dispatchAgentEvent(
      mergeEvent(["kit::spec"], {
        change: {
          number: 12,
          id: 7712,
          title: "Fix the thing",
          state: "merged",
          labels: ["kit::spec"],
          sourceBranch: "spec/issue-5",
        },
      }),
      input,
    );
    await dispatchAgentEvent(
      mergeEvent(["kit::task"]),
      input,
    );
    expect(closeIssueLane).toHaveBeenCalledTimes(1);
  });

  it("logs a failed lane issue close and still delivers the merge", async () => {
    const logs = spyLogs();
    try {
      const readMr = vi.fn(async () => ({
        id: 7712,
        labels: ["kit::task"],
        state: "merged",
      }));
      const closeIssueLane = vi.fn(async () => {
        throw new Error("forbidden");
      });
      const { input, dispatched } = makeInput({ readMr, closeIssueLane });
      const result = await dispatchAgentEvent(
        mergeEvent(["kit::task"], {
          change: {
            number: 12,
            id: 7712,
            title: "Fix the thing",
            state: "merged",
            labels: ["kit::task"],
            sourceBranch: "plan/issue-3",
          },
        }),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched[0]?.reason).toBe("mr_merged");
      expect(logs.errors()).toContain(
        "relay: lane issue #3 not closed project=42 mr=!12 (forbidden)",
      );
    } finally {
      logs.restore();
    }
  });

  it("wakes the scaffolder split with the delivery's default branch on a kit::spec merge", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::spec"],
      state: "merged",
    }));
    const { input, dispatched } = makeInput({ readMr });
    const result = await dispatchAgentEvent(
      mergeEvent(["kit::spec"], {
        repo: { id: "42", path: "group/project", defaultBranch: "release" },
        change: {
          number: 12,
          id: 7712,
          title: "Ship it",
          state: "merged",
          labels: ["kit::spec"],
        },
      }),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched).toEqual([{
      projectId: "42",
      projectPath: "group/project",
      mrIid: 12,
      mrId: 7712,
      role: "scaffolder",
      mode: "split",
      message: buildSplitModeMessage({
        mode: "split",
        mrIid: 12,
        title: "Ship it",
        defaultBranch: "release",
      }),
      reason: "mr_merged_spec",
      mrNotOpenAtWake: true,
    }]);
  });

  it("wakes the scaffolder epic-split with the trigger-ref fallback and then main", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::epic"],
      state: "merged",
    }));
    const fromEnv = makeInput({ readMr });
    const epicEvent = mergeEvent(["kit::epic"], {
      repo: { id: "42", path: "group/project" },
      change: {
        number: 12,
        id: 7712,
        title: "Auth epic",
        state: "merged",
        labels: ["kit::epic"],
      },
    });
    expect(
      await dispatchAgentEvent(epicEvent, {
        ...fromEnv.input,
        env: { KIT_TRIGGER_REF: "release" },
      }),
    ).toEqual({ dispatched: 1 });
    expect(fromEnv.dispatched[0]?.message).toBe(
      buildSplitModeMessage({
        mode: "epic-split",
        mrIid: 12,
        title: "Auth epic",
        defaultBranch: "release",
      }),
    );

    const fromMain = makeInput({ readMr });
    expect(
      await dispatchAgentEvent(epicEvent, { ...fromMain.input, env: {} }),
    ).toEqual({ dispatched: 1 });
    expect(fromMain.dispatched[0]?.message).toBe(
      buildSplitModeMessage({
        mode: "epic-split",
        mrIid: 12,
        title: "Auth epic",
        defaultBranch: "main",
      }),
    );
  });

  it("wipes only on a kit::docs merge", async () => {
    const logs = spyLogs();
    try {
      const readMr = vi.fn(async () => ({
        id: 7712,
        labels: ["kit::docs"],
        state: "merged",
      }));
      const { input, dispatched } = makeInput({ readMr });
      const result = await dispatchAgentEvent(
        mergeEvent(["kit::docs"]),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched).toEqual([{
        projectId: "42",
        projectPath: "group/project",
        mrIid: 12,
        mrId: 7712,
        role: "wipe",
        mode: "wipe",
        message: "",
        reason: "mr_merged",
        mrNotOpenAtWake: true,
      }]);
      expect(logs.lines()).toContain(
        "relay: mr merge wipe-only kit::docs project=42 mr=!12",
      );
    } finally {
      logs.restore();
    }
  });

  it("wipes the session on another merge", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task"],
      state: "merged",
    }));
    const { input, dispatched } = makeInput({ readMr });
    const result = await dispatchAgentEvent(
      mergeEvent(["kit::task"]),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched).toEqual([{
      projectId: "42",
      projectPath: "group/project",
      mrIid: 12,
      mrId: 7712,
      role: "wipe",
      mode: "wipe",
      message: "",
      reason: "mr_merged",
      mrNotOpenAtWake: true,
    }]);
  });

  it("runs the refactor sweep after the wake and counts it", async () => {
    const order: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      const line = String(args[0]);
      order.push(`log:${line}`);
    });
    try {
      const readMr = vi.fn(async () => ({
        id: 7712,
        labels: ["kit::refactor"],
        state: "merged",
      }));
      const readOpenJanitorMrs = vi.fn(async () => {
        order.push("readOpenJanitorMrs");
        return [];
      });
      const dispatch = vi.fn(async (work: AgentWork) => {
        order.push(`dispatch:${work.role}:${work.reason}`);
      });
      const { input } = makeInput({
        readMr,
        readOpenJanitorMrs,
        dispatch,
        dispatchDeps: { client: sweepClient() },
        env: MERGE_SWEEP_ENV,
      });
      const result = await dispatchAgentEvent(
        mergeEvent(["kit::refactor"]),
        input,
      );
      expect(result).toEqual({ dispatched: 2 });
      const entry =
        "log:relay: mr project=42 mr=!12 action=merge labels=kit::refactor";
      expect(order.filter((line) => line === entry)).toHaveLength(1);
      expect(order[0]).toBe(entry);
      expect(order.indexOf("dispatch:wipe:mr_merged")).toBeGreaterThan(0);
      expect(order.indexOf("readOpenJanitorMrs")).toBeGreaterThan(
        order.indexOf("dispatch:wipe:mr_merged"),
      );
      expect(order).toContain(
        "log:relay: janitor sweep create project=42 mr=!12 session=sess-sweep",
      );
    } finally {
      log.mockRestore();
    }
  });

  it("does not sweep on a non-refactor merge", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::task"],
      state: "merged",
    }));
    const readOpenJanitorMrs = vi.fn(async () => []);
    const { input } = makeInput({
      readMr,
      readOpenJanitorMrs,
      dispatchDeps: { client: sweepClient() },
      env: MERGE_SWEEP_ENV,
    });
    const result = await dispatchAgentEvent(
      mergeEvent(["kit::task"]),
      input,
    );
    expect(result).toEqual({ dispatched: 1 });
    expect(readOpenJanitorMrs).not.toHaveBeenCalled();
  });

  it("logs a failing sweep and contributes nothing to the dispatched count", async () => {
    const logs = spyLogs();
    try {
      const readMr = vi.fn(async () => ({
        id: 7712,
        labels: ["kit::refactor"],
        state: "merged",
      }));
      const readOpenJanitorMrs = vi.fn(async () => {
        throw new Error("gitlab down");
      });
      const { input } = makeInput({
        readMr,
        readOpenJanitorMrs,
        dispatchDeps: { client: sweepClient() },
        env: MERGE_SWEEP_ENV,
      });
      const result = await dispatchAgentEvent(
        mergeEvent(["kit::refactor"]),
        input,
      );
      expect(result).toEqual({ dispatched: 1 });
      expect(logs.errors()).toContain(
        "relay: janitor sweep failed project=42 mr=!12: gitlab down",
      );
    } finally {
      logs.restore();
    }
  });

  it("sweeps once per merged MR across handler instances and again for another MR", async () => {
    const logs = spyLogs();
    try {
      const readMr = vi.fn(async () => ({
        id: 7712,
        labels: ["kit::refactor"],
        state: "merged",
      }));
      const make = () =>
        makeInput({
          readMr,
          readOpenJanitorMrs: vi.fn(async () => []),
          dispatchDeps: { client: sweepClient() },
          env: MERGE_SWEEP_ENV,
        });
      const first = make();
      const second = make();
      const other = make();
      expect(
        await dispatchAgentEvent(
          mergeEvent(["kit::refactor"], {
            change: {
              number: 12,
              id: 7712,
              title: "Fix the thing",
              state: "merged",
              labels: ["kit::refactor"],
            },
          }),
          first.input,
        ),
      ).toEqual({ dispatched: 2 });
      expect(
        await dispatchAgentEvent(
          mergeEvent(["kit::refactor"], {
            change: {
              number: 12,
              id: 7712,
              title: "Fix the thing",
              state: "merged",
              labels: ["kit::refactor"],
            },
          }),
          second.input,
        ),
      ).toEqual({ dispatched: 1 });
      expect(logs.lines()).toContain(
        "relay: janitor sweep skipped project=42 mr=!12 reason=already_ran",
      );
      expect(
        await dispatchAgentEvent(
          mergeEvent(["kit::refactor"], {
            change: {
              number: 13,
              id: 7713,
              title: "Another thing",
              state: "merged",
              labels: ["kit::refactor"],
            },
          }),
          other.input,
        ),
      ).toEqual({ dispatched: 2 });
    } finally {
      logs.restore();
    }
  });

  it("sweeps again after resetJanitorSweeps clears the set", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::refactor"],
      state: "merged",
    }));
    const readOpenJanitorMrs = vi.fn(async () => []);
    const make = () =>
      makeInput({
        readMr,
        readOpenJanitorMrs,
        dispatchDeps: { client: sweepClient() },
        env: MERGE_SWEEP_ENV,
      });
    const first = make();
    expect(
      await dispatchAgentEvent(mergeEvent(["kit::refactor"]), first.input),
    ).toEqual({ dispatched: 2 });
    resetJanitorSweeps();
    const second = make();
    expect(
      await dispatchAgentEvent(mergeEvent(["kit::refactor"]), second.input),
    ).toEqual({ dispatched: 2 });
    expect(readOpenJanitorMrs).toHaveBeenCalledTimes(2);
  });

  it("never sweeps without a runtime", async () => {
    const readMr = vi.fn(async () => ({
      id: 7712,
      labels: ["kit::refactor"],
      state: "merged",
    }));
    const readOpenJanitorMrs = vi.fn(async () => []);
    const { input, dispatch } = makeInput({
      readMr,
      readOpenJanitorMrs,
      dispatchDeps: null,
      env: MERGE_SWEEP_ENV,
    });
    const result = await dispatchAgentEvent(
      mergeEvent(["kit::refactor"]),
      input,
    );
    expect(result).toEqual({ dispatched: 0, error: MISSING_RUNTIME });
    expect(dispatch).not.toHaveBeenCalled();
    expect(readOpenJanitorMrs).not.toHaveBeenCalled();
  });
});

describe("shared dispatch closure", () => {
  it("enriches only an agent wake that has a message", async () => {
    const seen: AgentWork[] = [];
    const deps = runtimeDeps();
    const run = createDispatchClosure({
      dispatchDeps: deps,
      subscriptionLine: "Subscribed by @maintainer.",
      dispatch: async (work) => {
        seen.push(work);
      },
    });
    await run({
      projectId: "42",
      mrIid: 12,
      mrId: 7712,
      role: "developer",
      mode: "agent",
      message: "Fix the failure.",
      reason: "ci_failed",
    });
    await run({
      projectId: "42",
      mrIid: 12,
      mrId: 7712,
      role: "developer",
      mode: "agent",
      message: "",
      reason: "ci_failed",
    });
    await run({
      projectId: "42",
      mrIid: 12,
      mrId: 7712,
      role: "developer",
      mode: "split",
      message: "Scripted prompt.",
      reason: "split",
    });
    expect(seen.map((work) => work.message)).toEqual([
      "Subscribed by @maintainer.\n\nFix the failure.",
      "",
      "Scripted prompt.",
    ]);
  });

  it("falls back to the event project path unless the work item names one", async () => {
    const seen: AgentWork[] = [];
    const run = createDispatchClosure({
      dispatchDeps: runtimeDeps(),
      projectPath: "group/project",
      dispatch: async (work) => {
        seen.push(work);
      },
    });
    await run({
      projectId: "42",
      mrIid: 12,
      mrId: 7712,
      role: "developer",
      mode: "agent",
      message: "Fix the failure.",
      reason: "ci_failed",
    });
    await run({
      projectId: "42",
      projectPath: "work/project",
      mrIid: 12,
      mrId: 7712,
      role: "developer",
      mode: "agent",
      message: "Fix the failure.",
      reason: "ci_failed",
    });
    expect(seen.map((work) => work.projectPath)).toEqual([
      "group/project",
      "work/project",
    ]);
  });

  it("rejects a dispatch when the relay has no runtime", async () => {
    const dispatch = vi.fn(async () => undefined);
    const run = createDispatchClosure({ dispatchDeps: null, dispatch });
    await expect(
      run({
        projectId: "42",
        mrIid: 12,
        mrId: 7712,
        role: "developer",
        mode: "agent",
        message: "Fix the failure.",
        reason: "ci_failed",
      }),
    ).rejects.toThrow(MISSING_RUNTIME);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
