/**
 * `session.stop` body. The runtime is a stub: every test injects a narrow
 * `SessionControlClient`, so nothing here touches the network, and the
 * no-status / no-redispatch assertions watch the calls the client never gets.
 */
import { describe, expect, it, vi } from "vitest";
import { agencySessionName } from "../../runtime/session.ts";
import type { SessionControlClient } from "../../runtime/session-control.ts";
import { ToolNotAllowedError, type ToolContext } from "../types.ts";
import { sessionStop } from "./session-stop.ts";
import type { GitLabClient } from "../../gitlab/client.ts";
import { gitLabForge } from "../../forge/gitlab.ts";

type Session = { id: string; name?: string; status: string };

function stubClient(sessions: Session[]): SessionControlClient & {
  list: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
} {
  return {
    list: vi.fn(() => Promise.resolve(sessions)),
    delete: vi.fn(() => Promise.resolve()),
  } as unknown as SessionControlClient & {
    list: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
}

function ctx(role: ToolContext["role"] = "operator"): ToolContext {
  return {
    role,
    projectId: "406",
    mrIid: 12,
    forge: gitLabForge({} as GitLabClient),
    getCurrentLabels: () => Promise.resolve([]),
    getLabelEvents: () => Promise.resolve([]),
    applyStatusChange: vi.fn(() => Promise.resolve()),
  };
}

const DEVELOPER = { id: "s1", name: "agency-406-12-developer", status: "ready" };

describe("sessionStop", () => {
  it("stops a session by exact name and reports it", async () => {
    const client = stubClient([DEVELOPER]);
    const out = await sessionStop(ctx(), { sessionName: DEVELOPER.name }, client);
    expect(out).toEqual({ stopped: true, name: DEVELOPER.name });
    expect(client.delete).toHaveBeenCalledTimes(1);
    expect(client.delete).toHaveBeenCalledWith("s1");
  });

  it("resolves a triple through agencySessionName", async () => {
    const name = agencySessionName("406", 12, "developer");
    const client = stubClient([DEVELOPER]);
    const out = await sessionStop(ctx(), {
      projectId: "406",
      mrIid: 12,
      role: "developer",
    }, client);
    expect(name).toBe("agency-406-12-developer");
    expect(out).toEqual({ stopped: true, name });
  });

  it("resolves the push slot when mrIid <= 0", async () => {
    // The `push-` branch is the one a hand-built name would miss: assert the
    // tool finds the session the helper names, not `agency-42-0-documenter`.
    const name = agencySessionName("42", 0, "documenter");
    expect(name).toBe("agency-42-push-documenter");
    const client = stubClient([{ id: "d1", name, status: "ready" }]);
    const out = await sessionStop(ctx(), {
      projectId: "42",
      mrIid: 0,
      role: "documenter",
    }, client);
    expect(out).toEqual({ stopped: true, name });
  });

  it("refuses when nothing matches", async () => {
    const client = stubClient([]);
    const out = await sessionStop(ctx(), { sessionName: "agency-406-12-developer" }, client);
    expect(out).toEqual({
      stopped: false,
      name: "agency-406-12-developer",
      error: "no session agency-406-12-developer",
    });
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("refuses on multiple matches and stops nothing", async () => {
    const client = stubClient([
      { id: "a", name: "agency-406-12-developer", status: "ready" },
      { id: "b", name: "agency-406-12-developer", status: "stopped" },
    ]);
    const out = await sessionStop(ctx(), {
      projectId: "406",
      mrIid: 12,
      role: "developer",
    }, client);
    expect(out.stopped).toBe(false);
    expect(out.error).toMatch(/multiple sessions match/);
    expect(out.candidates).toEqual([
      "agency-406-12-developer",
      "agency-406-12-developer",
    ]);
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("refuses every name under the operator prefix", async () => {
    const client = stubClient([
      { id: "o1", name: "agency-operator-abc", status: "ready" },
    ]);
    const exact = await sessionStop(ctx(), { sessionName: "agency-operator-abc" }, client);
    expect(exact.stopped).toBe(false);
    expect(exact.error).toMatch(/refusing to stop the operator's own session/);
    // A peer conversation's session shares the prefix and is refused too, so
    // "stop a stuck agent" can never become "delete the other chat".
    const peer = await sessionStop(
      ctx(),
      { sessionName: "agency-operator-other" },
      client,
      { KIT_SESSION_NAME: "agency-operator-mine" } as NodeJS.ProcessEnv,
    );
    expect(peer.stopped).toBe(false);
    expect(peer.error).toMatch(/refusing to stop the operator's own session/);
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("refuses the caller's own session by KIT_SESSION_NAME", async () => {
    const client = stubClient([
      { id: "o1", name: "agency-406-12-developer", status: "ready" },
    ]);
    const out = await sessionStop(
      ctx(),
      { sessionName: "agency-406-12-developer" },
      client,
      { KIT_SESSION_NAME: "agency-406-12-developer" } as NodeJS.ProcessEnv,
    );
    expect(out.stopped).toBe(false);
    expect(out.error).toMatch(/refusing to stop this session/);
    expect(client.list).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });

  it("refuses the caller's own session with no env argument (live path)", async () => {
    // The live session supplies KIT_SESSION_NAME on `process.env`; passing no
    // `env` exercises the real default, so a wrong variable name fails here.
    const client = stubClient([
      { id: "o1", name: "agency-operator-mine", status: "ready" },
    ]);
    const saved = process.env.KIT_SESSION_NAME;
    process.env.KIT_SESSION_NAME = "agency-operator-mine";
    try {
      const out = await sessionStop(
        ctx(),
        { sessionName: "agency-operator-mine" },
        client,
      );
      expect(out.stopped).toBe(false);
      expect(out.error).toMatch(/refusing to stop this session/);
      expect(client.delete).not.toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.KIT_SESSION_NAME;
      else process.env.KIT_SESSION_NAME = saved;
    }
  });

  it("does not refuse the caller's own session from RIG_SESSION_NAME", async () => {
    // The attach-shell variable is not the contract; reading it would leave the
    // gate inert in the ACP work service, where tools actually run.
    const client = stubClient([DEVELOPER]);
    const out = await sessionStop(
      ctx(),
      { sessionName: DEVELOPER.name },
      client,
      {
        KIT_SESSION_NAME: "",
        RIG_SESSION_NAME: DEVELOPER.name,
      } as NodeJS.ProcessEnv,
    );
    expect(out).toEqual({ stopped: true, name: DEVELOPER.name });
  });

  it("stops a peer MR session when KIT_SESSION_NAME is a different session", async () => {
    // The M4 fix must not over-refuse: a live operator session stopping a
    // developer session still works.
    const client = stubClient([DEVELOPER]);
    const out = await sessionStop(
      ctx(),
      { sessionName: DEVELOPER.name },
      client,
      { KIT_SESSION_NAME: "agency-operator-mine" } as NodeJS.ProcessEnv,
    );
    expect(out).toEqual({ stopped: true, name: DEVELOPER.name });
    expect(client.delete).toHaveBeenCalledWith("s1");
  });

  it("ignores a blank KIT_SESSION_NAME", async () => {
    const client = stubClient([DEVELOPER]);
    const out = await sessionStop(
      ctx(),
      { sessionName: DEVELOPER.name },
      client,
      { KIT_SESSION_NAME: "  " } as NodeJS.ProcessEnv,
    );
    expect(out).toEqual({ stopped: true, name: DEVELOPER.name });
  });

  it("returns the not-configured result when there is no client", async () => {
    const out = await sessionStop(ctx(), { sessionName: "agency-406-12-developer" }, null);
    expect(out).toEqual({
      stopped: false,
      error:
        "runtime client not configured (KIT_SESSION_CONTROL_TOKEN): this session was " +
        "not started through an operator entry point",
    });
  });

  it("asks for a target when the data names nothing", async () => {
    const client = stubClient([]);
    const out = await sessionStop(ctx(), {}, client);
    expect(out.stopped).toBe(false);
    expect(out.error).toMatch(/needs sessionName or projectId \+ role/);
    expect(client.list).not.toHaveBeenCalled();
  });

  it("rejects an empty role rather than building a truncated name", async () => {
    const client = stubClient([]);
    for (const role of ["", "  "]) {
      const out = await sessionStop(ctx(), { projectId: "406", role }, client);
      expect(out.stopped).toBe(false);
      expect(out.error).toMatch(/needs sessionName or projectId \+ role/);
    }
    expect(client.list).not.toHaveBeenCalled();
  });

  it("never writes a status label and never re-dispatches", async () => {
    const c = ctx();
    const client = stubClient([DEVELOPER]);
    await sessionStop(c, { sessionName: DEVELOPER.name }, client);
    expect(c.applyStatusChange).not.toHaveBeenCalled();
    // The narrow client exposes list + delete only; anything else would be a
    // widening of the interface. Assert the surface the body is allowed.
    expect(Object.keys(client).sort()).toEqual(["delete", "list"]);
  });

  it("rejects a role the ACL does not grant session.stop", async () => {
    const client = stubClient([DEVELOPER]);
    await expect(
      sessionStop(ctx("developer"), { sessionName: DEVELOPER.name }, client),
    ).rejects.toBeInstanceOf(ToolNotAllowedError);
    expect(client.list).not.toHaveBeenCalled();
  });
});
