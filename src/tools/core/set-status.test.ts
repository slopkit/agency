/**
 * The operator's `mr_set_status` is ungated: any `STATUS` target, no
 * `canTransition`, no round budget, same side-effect table. That behavior is
 * `setStatusAny`, asserted here at the core level because the operator mounts
 * no Flue tool.
 */
import { describe, expect, it, vi } from "vitest";
import { STATUS } from "../../gitlab/labels.ts";
import { sideEffectsFor } from "../../gitlab/status-machine.ts";
import { setStatusAny } from "./set-status.ts";
import { noStep } from "../step.ts";
import type { ToolContext } from "../types.ts";

function mockCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    role: "operator",
    projectId: "1",
    mrIid: 42,
    gitlab: {} as ToolContext["gitlab"],
    getCurrentLabels: () => Promise.resolve([STATUS.draft]),
    getLabelEvents: () => Promise.resolve([]),
    applyStatusChange: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe("setStatusAny", () => {
  it("applies an edge the state machine forbids (draft → approved)", async () => {
    const applyStatusChange = vi.fn(() => Promise.resolve());
    const ctx = mockCtx({ applyStatusChange });
    const out = await setStatusAny(
      ctx,
      { to: STATUS.approved },
      noStep,
    );
    expect(out).toEqual({
      from: STATUS.draft,
      to: STATUS.approved,
      sideEffects: [...sideEffectsFor(STATUS.draft, STATUS.approved)],
    });
    expect(applyStatusChange).toHaveBeenCalledWith({
      from: STATUS.draft,
      to: STATUS.approved,
      sideEffects: [...sideEffectsFor(STATUS.draft, STATUS.approved)],
    });
  });

  it("skips the round budget even with a long label history", async () => {
    const applyStatusChange = vi.fn(() => Promise.resolve());
    const events = Array.from({ length: 12 }, (_, i) => ({
      label: { name: STATUS.readyForReview },
      created_at: new Date(Date.now() - i * 60_000).toISOString(),
      id: i,
    })) as never[];
    const ctx = mockCtx({
      applyStatusChange,
      getCurrentLabels: () => Promise.resolve([STATUS.readyForReview]),
      getLabelEvents: () => Promise.resolve(events),
    });
    // `setStatus` for an AgentRole would throw BudgetExceededError here.
    await expect(
      setStatusAny(ctx, { to: STATUS.testing }, noStep),
    ).resolves.toMatchObject({ to: STATUS.testing });
    expect(applyStatusChange).toHaveBeenCalledTimes(1);
  });

  it("rejects a target when the MR has no recognizable status label", async () => {
    const ctx = mockCtx({ getCurrentLabels: () => Promise.resolve([]) });
    await expect(
      setStatusAny(ctx, { to: STATUS.approved }, noStep),
    ).rejects.toThrow(/no recognizable status/);
  });

  it("enforces the ACL row: a role without mr.setStatus is rejected", async () => {
    // `setStatusAny` is reached directly by the operator adapter, so the body
    // must gate on the ACL rather than trusting the caller. The steward holds
    // no `mr.setStatus` (see acl.ts).
    const ctx = mockCtx({ role: "steward" });
    await expect(
      setStatusAny(ctx, { to: STATUS.approved }, noStep),
    ).rejects.toThrow(/not allowed/);
  });

  it("still applies undraft side effects on → ready-for-review", async () => {
    const applyStatusChange = vi.fn(() => Promise.resolve());
    const ctx = mockCtx({
      applyStatusChange,
      getCurrentLabels: () => Promise.resolve([STATUS.inProgress]),
    });
    await setStatusAny(ctx, { to: STATUS.readyForReview }, noStep);
    expect(applyStatusChange).toHaveBeenCalledWith({
      from: STATUS.inProgress,
      to: STATUS.readyForReview,
      sideEffects: ["undraft"],
    });
  });
});
