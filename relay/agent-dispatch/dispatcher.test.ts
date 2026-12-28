import { describe, expect, it, vi } from "vitest";
import type { CiEvent, ForgeEvent } from "../../src/forge/events.ts";
import type { AgentWork } from "../../src/relay/types.ts";
import type { DispatchDeps } from "../dispatch.ts";
import { MISSING_RUNTIME } from "../env-deps.ts";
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

function makeInput(overrides: Partial<AgentDispatchInput> = {}) {
  const dispatched: AgentWork[] = [];
  const cap = overrides.ciCapNotified ?? new Set<string>();
  const readMr = vi.fn(async () => ({
    id: 7712,
    labels: IN_PROGRESS_LABELS,
    state: "open",
  }));
  const readMrPipelines = vi.fn(async () => [{ status: "failed" }]);
  const dispatch = vi.fn(async (work: AgentWork) => {
    dispatched.push(work);
  });
  const input: AgentDispatchInput = {
    projectId: "42",
    projectPath: "group/project",
    apiToken: "token",
    dispatchDeps: runtimeDeps(),
    ciCapNotified: cap,
    readMr,
    readMrPipelines,
    dispatch,
    ...overrides,
  };
  return { input, cap, dispatched, readMr, readMrPipelines, dispatch };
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
