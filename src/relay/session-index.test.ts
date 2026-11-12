import { describe, expect, it, vi } from "vitest";
import {
  recordSessionOnMr,
  renderSessionLine,
  sessionPageUrl,
  type SessionIndexGitlab,
} from "./session-index.ts";

const RUNTIME = "https://rig.slopkit.dev";

function fakeGitlab(description = "") {
  const state = { description };
  const updateMergeRequest = vi.fn(async (
    _iid: number,
    body: Record<string, unknown>,
  ) => {
    state.description = String(body.description ?? "");
    return {};
  });
  const gitlab: SessionIndexGitlab = {
    getMergeRequest: vi.fn(async () => ({ description: state.description })),
    updateMergeRequest,
  };
  return { gitlab, state, updateMergeRequest };
}

describe("sessionPageUrl", () => {
  it("links the runtime's session page", () => {
    expect(sessionPageUrl(RUNTIME, "agency-102-203-developer")).toBe(
      "https://rig.slopkit.dev/sessions/agency-102-203-developer",
    );
  });

  it("trims a trailing slash and encodes the name", () => {
    expect(sessionPageUrl("https://rig.example/", "a b")).toBe(
      "https://rig.example/sessions/a%20b",
    );
  });

  it("invents no link without a runtime URL", () => {
    expect(sessionPageUrl(undefined, "agency-102-203-developer")).toBeNull();
    expect(sessionPageUrl("", "agency-102-203-developer")).toBeNull();
    expect(sessionPageUrl("   ", "agency-102-203-developer")).toBeNull();
  });
});

describe("renderSessionLine", () => {
  it("names the role, the session and a link", () => {
    expect(
      renderSessionLine({
        role: "developer",
        sessionName: "agency-102-203-developer",
        runtimeUrl: RUNTIME,
      }),
    ).toBe(
      "- developer · `agency-102-203-developer` · " +
        "[open session](https://rig.slopkit.dev/sessions/agency-102-203-developer)",
    );
  });

  it("keeps the session readable without a runtime URL", () => {
    expect(
      renderSessionLine({
        role: "developer",
        sessionName: "agency-102-203-developer",
      }),
    ).toBe("- developer · `agency-102-203-developer`");
  });
});

describe("recordSessionOnMr", () => {
  it("appends the block when the description has none", async () => {
    const { gitlab, state } = fakeGitlab("Human note.\n");
    const result = await recordSessionOnMr({
      gitlab,
      mrIid: 203,
      entry: {
        role: "developer",
        sessionName: "agency-102-203-developer",
        runtimeUrl: RUNTIME,
      },
    });
    expect(result).toEqual({ changed: true });
    expect(state.description).toContain("Human note.");
    expect(state.description).toContain("<!-- kit:sessions -->");
    expect(state.description).toContain("`agency-102-203-developer`");
  });

  it("writes once and leaves a repeat dispatch unchanged", async () => {
    const { gitlab, updateMergeRequest } = fakeGitlab();
    const entry = {
      role: "developer",
      sessionName: "agency-102-203-developer",
      runtimeUrl: RUNTIME,
    };
    await recordSessionOnMr({ gitlab, mrIid: 203, entry });
    await recordSessionOnMr({ gitlab, mrIid: 203, entry });
    expect(updateMergeRequest).toHaveBeenCalledTimes(1);
  });

  it("throws so the caller can log a failed read", async () => {
    const gitlab: SessionIndexGitlab = {
      getMergeRequest: vi.fn(async () => {
        throw new Error("get MR !203: 401 Unauthorized");
      }),
      updateMergeRequest: vi.fn(async () => ({})),
    };
    await expect(
      recordSessionOnMr({
        gitlab,
        mrIid: 203,
        entry: { role: "developer", sessionName: "agency-102-203-developer" },
      }),
    ).rejects.toThrow(/401 Unauthorized/);
    expect(gitlab.updateMergeRequest).not.toHaveBeenCalled();
  });

  it("throws when the write is refused", async () => {
    const gitlab: SessionIndexGitlab = {
      getMergeRequest: vi.fn(async () => ({ description: "" })),
      updateMergeRequest: vi.fn(async () => {
        throw new Error("update MR !203: 403 Forbidden");
      }),
    };
    await expect(
      recordSessionOnMr({
        gitlab,
        mrIid: 203,
        entry: { role: "developer", sessionName: "agency-102-203-developer" },
      }),
    ).rejects.toThrow(/403 Forbidden/);
  });

  it("gives up after its bound instead of holding the wake", async () => {
    const gitlab: SessionIndexGitlab = {
      getMergeRequest: () => new Promise(() => {}),
      updateMergeRequest: vi.fn(async () => ({})),
    };
    await expect(
      recordSessionOnMr({
        gitlab,
        mrIid: 203,
        entry: { role: "developer", sessionName: "agency-102-203-developer" },
        timeoutMs: 20,
      }),
    ).rejects.toThrow(/exceeded 20ms/);
  });
});
