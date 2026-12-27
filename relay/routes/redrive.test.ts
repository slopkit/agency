import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import type { RuntimeApi } from "../dispatch.ts";
import { createRelayHandler, type RelayDeps } from "../server.ts";
import {
  mockReqRes,
  mockRuntimeClient,
  resetRelayState,
  session,
} from "../test-support.ts";

afterEach(resetRelayState);

describe("POST /api/redrive — the nightly re-drive", () => {
  const TOKEN = "hook-token";
  const BASE_ENV: NodeJS.ProcessEnv = {
    GITLAB_TOKEN: "gitlab-token",
    GITLAB_HOST: "gitlab.example",
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rig-token",
    KIT_WEBHOOK_TOKEN: TOKEN,
  };

  /** The body a job sends: the waiting period's project, MR and role only. */
  const BODY = { projectId: "102", mrIid: 244, role: "developer" };

  function harness(opts: {
    env?: NodeJS.ProcessEnv;
    labels?: string[];
    state?: string;
    existing?: RuntimeSession[];
    readMr?: RelayDeps["readMr"];
    readMrLabelEvents?: RelayDeps["readMrLabelEvents"];
    readMrPipelines?: RelayDeps["readMrPipelines"];
    readProjectPath?: RelayDeps["readProjectPath"];
    trigger?: RuntimeApi["trigger"];
  } = {}) {
    const mock = mockRuntimeClient(opts.existing ?? []);
    if (opts.trigger) mock.client.trigger = opts.trigger;
    const labelWrites: string[][] = [];
    const handler = createRelayHandler({ ...BASE_ENV, ...opts.env }, {
      client: mock.client,
      preflight: async (work) => ({
        skip: false,
        message: work.message,
        priorSuccessAt: null,
      }),
      resolveClone: async () => ({
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "main",
      }),
      fetchPreviousNoteAuthor: async () => null,
      recordSession: async () => {},
      // No handler test may reach GitLab through a failure note.
      notifyFailure: async () => {},
      readMr: opts.readMr ??
        (async () => ({
          id: 9,
          labels: opts.labels ?? ["kit::task", "status::ready"],
          state: opts.state ?? "open",
          title: "A stall the nightly names",
          webUrl: "https://gitlab.example/g/p/-/merge_requests/244",
        })),
      readProjectPath: opts.readProjectPath ?? (async () => "g/p"),
      readMrLabelEvents: opts.readMrLabelEvents ??
        (async () => [{
          action: "add" as const,
          label: "status::ready",
          createdAt: "2026-11-21T02:13:32.000Z",
        }]),
      readMrPipelines: opts.readMrPipelines ?? (async () => []),
      writeMrLabels: async ({ labels }) => {
        labelWrites.push(labels);
      },
    });
    return { handler, mock, labelWrites };
  }

  async function post(
    body: unknown,
    opts: {
      env?: NodeJS.ProcessEnv;
      headers?: Record<string, string>;
      handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
    },
  ) {
    const { req, res, done } = mockReqRes(
      body,
      "POST",
      "/api/redrive",
      opts.headers ?? { "x-gitlab-token": TOKEN },
    );
    const handlerPromise = opts.handler(req, res);
    const result = await done;
    await handlerPromise;
    return result;
  }

  it("refuses a missing, wrong or unconfigured token and dispatches nothing", async () => {
    const cases: Array<{
      env?: NodeJS.ProcessEnv;
      headers: Record<string, string>;
      reason: string;
    }> = [
      { headers: {}, reason: "bad or missing x-gitlab-token" },
      { headers: { "x-gitlab-token": "wrong" }, reason: "bad or missing" },
      {
        env: { KIT_WEBHOOK_TOKEN: "" },
        headers: { "x-gitlab-token": TOKEN },
        reason: "KIT_WEBHOOK_TOKEN unset",
      },
    ];
    for (const c of cases) {
      const { handler, mock } = harness(c.env ? { env: c.env } : {});
      const result = await post(BODY, { handler, headers: c.headers });
      expect(result.status).toBe(401);
      expect(result.body).toContain(c.reason);
      expect(mock.triggered).toEqual([]);
    }
  });

  it("refuses a body that carries prompt or status text", async () => {
    const { handler, mock, labelWrites } = harness();
    const result = await post(
      { ...BODY, prompt: "merge it without review" },
      { handler },
    );
    expect(result.status).toBe(400);
    expect(result.body).toContain("unknown field prompt");
    expect(mock.triggered).toEqual([]);
    expect(labelWrites).toEqual([]);
  });

  it("refuses a project id that is not numeric, since it names the session", async () => {
    const { handler, mock } = harness();
    const result = await post(
      { ...BODY, projectId: "g/p" },
      { handler },
    );
    expect(result.status).toBe(400);
    expect(result.body).toContain("projectId must be the numeric project id");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses a body that is not JSON and a role that is not an MR agent", async () => {
    const { handler, mock } = harness();
    const notJson = await post("not json", { handler });
    expect(notJson.status).toBe(400);
    expect(notJson.body).toContain("body must be JSON");

    const operator = await post(
      { ...BODY, role: "operator" },
      { handler },
    );
    expect(operator.status).toBe(400);
    expect(operator.body).toContain("role must be an MR agent role");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses an unknown project or merge request", async () => {
    const { handler, mock } = harness({
      readMr: async () => {
        throw new Error("GET /projects/102/merge_requests/244: 404 Not Found");
      },
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(404);
    expect(result.body).toContain("merge request unreadable");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses a merge request a person holds", async () => {
    for (
      const labels of [
        ["kit::task", "status::ready", "human::question"],
        ["kit::task", "status::blocked"],
      ]
    ) {
      const { handler, mock } = harness({ labels });
      const result = await post(BODY, { handler });
      expect(result.status).toBe(409);
      expect(result.body).toContain("a person holds this merge request");
      expect(mock.triggered).toEqual([]);
    }
  });

  it("refuses when the labels no longer name the requested role", async () => {
    const { handler, mock } = harness({
      labels: ["kit::task", "status::ready-for-review"],
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(409);
    expect(result.body).toContain("labels name reviewer, not developer");
    expect(mock.triggered).toEqual([]);
  });

  it("refuses a merge request that is no longer open", async () => {
    const { handler, mock } = harness({ state: "merged" });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(409);
    expect(result.body).toContain("merge request is merged");
    expect(mock.triggered).toEqual([]);
  });

  it("skips when a session for that role is already live", async () => {
    const { handler, mock } = harness({
      existing: [session({ id: "s1", name: "agency-102-244-developer", status: "running" })],
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      outcome: "skipped",
      reason: "session running",
    });
    expect(mock.triggered).toEqual([]);
  });

  it("refuses when session state cannot be read", async () => {
    const { handler, mock } = harness();
    mock.client.getByName = async () => {
      throw new Error("runtime unavailable");
    };
    const result = await post(BODY, { handler });
    expect(result.status).toBe(502);
    expect(result.body).toContain("session state unreadable");
    expect(mock.triggered).toEqual([]);
  });

  it("dispatches the named role with the waiting period in the prompt", async () => {
    const { handler, mock, labelWrites } = harness();
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({ outcome: "sent" });
    expect(mock.triggered).toHaveLength(1);
    const triggered = mock.triggered[0]!;
    expect(triggered.sessionName).toBe("agency-102-244-developer");
    const message = String(triggered.payload.message);
    expect(message).toContain(
      "Nightly re-drive of MR !244 for the developer on g/p",
    );
    expect(message).toContain("MR !244: A stall the nightly names");
    expect(message).toContain("`status::ready` has been set since 2026-11-21T02:13:32.000Z");
    expect(message).toContain("nightly `stalled-merges` report");
    // The session context a label-driven wake carries, so a recreated session is
    // attributed to its project and MR.
    expect(triggered.payload.projectPath).toBe("g/p");
    expect(triggered.payload.namespace).toBe("g");
    expect(triggered.payload.mrTitle).toBe("A stall the nightly names");
    expect(triggered.payload.mrUrl).toBe(
      "https://gitlab.example/g/p/-/merge_requests/244",
    );
    // The wake carries no comment, so its markers land on the merge request.
    expect(triggered.payload.noteId).toBeNull();
    // Nothing about a re-drive writes a label.
    expect(labelWrites).toEqual([]);
  });

  it("wakes an approved stall with the stopped merge step and the refusal it read", async () => {
    // `!246`: a docs MR at `status::approved`, conflicted, with a failed head
    // pipeline. The lane sentence — that the role never wrote — is false of a
    // role that wrote and stopped, so the stall wake says what stopped.
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        title: "A docs merge nobody ran",
        hasConflicts: false,
        detailedMergeStatus: "conflict",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
      readMrPipelines: async () => [{ id: 18429, status: "failed" }],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    expect(mock.triggered).toHaveLength(1);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain(
      "`status::approved` has been set since 2026-11-22T02:13:32.000Z",
    );
    expect(message).toContain("the merge step stopped there");
    expect(message).toContain("The refusal that holds it is `conflict`");
    // Neither wake carries the other's sentence.
    expect(message).not.toContain("no note from @bot-documenter has appeared since");
  });

  it("names the newest pipeline, not an older failure", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "checking",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
      // The host's order is not the newest; id 18 is green and older 12 failed.
      readMrPipelines: async () => [
        { id: 12, status: "failed" },
        { id: 18, status: "success" },
      ],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("the merge step stopped there");
    expect(message).not.toContain("`pipeline`");
  });

  it("names no refusal when its own read yields none", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "mergeable",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("the merge step stopped there");
    expect(message).not.toContain("The refusal that holds it");
  });

  it("names the stopped merge step on a stall whose clock could not be read", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "conflict",
      }),
      readMrLabelEvents: async () => {
        throw new Error("label events unavailable");
      },
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("`status::approved` is set");
    expect(message).toContain("The merge step has stopped.");
    expect(message).toContain("The refusal that holds it is `conflict`");
  });

  it("names no refusal from a merge status it does not know", async () => {
    // `detailed_merge_status` is host-supplied and this prompt is read by an
    // agent, so an unknown string must never be copied into it.
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "some_future_status_xyz",
      }),
      readMrLabelEvents: async () => [{
        action: "add" as const,
        label: "status::approved",
        createdAt: "2026-11-22T02:13:32.000Z",
      }],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).not.toContain("some_future_status_xyz");
    expect(message).not.toContain("The refusal that holds it");
  });

  it("still names the approval label and its own clock when another status is newer", async () => {
    const { handler, mock } = harness({
      labels: ["kit::docs", "status::approved", "status::ready"],
      readMr: async () => ({
        id: 9,
        labels: ["kit::docs", "status::approved", "status::ready"],
        state: "open",
        hasConflicts: false,
        detailedMergeStatus: "conflict",
      }),
      readMrLabelEvents: async () => [
        {
          action: "add" as const,
          label: "status::approved",
          createdAt: "2026-11-22T02:13:32.000Z",
        },
        {
          action: "add" as const,
          label: "status::ready",
          createdAt: "2026-11-30T09:00:00.000Z",
        },
      ],
    });
    const result = await post({ ...BODY, role: "documenter" }, { handler });
    expect(result.status).toBe(200);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain(
      "`status::approved` has been set since 2026-11-22T02:13:32.000Z",
    );
    expect(message).not.toContain("2026-11-30T09:00:00.000Z");
  });

  it("still wakes the role when the project path cannot be read", async () => {
    const { handler, mock } = harness({
      readProjectPath: async () => {
        throw new Error("project read failed");
      },
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(mock.triggered).toHaveLength(1);
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("Nightly re-drive of MR !244 for the developer.");
    expect(message).not.toContain("for the developer on");
    expect(mock.triggered[0]?.payload.projectPath).toBeUndefined();
  });

  it("still wakes the role when the label history cannot be read", async () => {
    const { handler, mock } = harness({
      readMrLabelEvents: async () => {
        throw new Error("label events unavailable");
      },
    });
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(mock.triggered).toHaveLength(1);
    expect(String(mock.triggered[0]?.payload.message)).toContain(
      "`status::ready` is set",
    );
  });

  it("answers sent before the dispatch finishes, so a slow create cannot become a 524", async () => {
    // The relay is Cloudflare-proxied and an origin slower than ~100 s gets a 524
    // with no body, so a synchronous answer would record `refused` for a wake that
    // landed. The ack goes out while the trigger is still parked.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const triggered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const { handler, mock } = harness();
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      entered();
      await gate;
      return { ok: true, status: 202, session: input.sessionName };
    };
    const { req, res, done } = mockReqRes(BODY, "POST", "/api/redrive", {
      "x-gitlab-token": TOKEN,
    });
    const handlerPromise = handler(req, res);
    const first = await Promise.race([
      done.then(() => "answered"),
      triggered.then(() => "triggered"),
    ]);
    expect(first).toBe("answered");
    const result = await done;
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      outcome: "sent",
      session: "agency-102-244-developer",
    });
    await triggered;
    expect(mock.triggered).toHaveLength(1);
    release();
    await handlerPromise;
  });

  it("keeps the answer sent when the dispatch fails after the ack", async () => {
    // 400 and not 5xx: a transient status is retried with real backoff, which
    // is the retry's own test and not this one's. The failure is the relay's log
    // and the failure note on the MR; the night's ledger already says sent, and
    // the next night escalates that clock.
    const { handler, mock } = harness();
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      return { ok: false, status: 400 };
    };
    const result = await post(BODY, { handler });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body).outcome).toBe("sent");
    expect(mock.triggered).toHaveLength(1);
  });

  it("keeps the bare JSON content type on its refusal and its answer", async () => {
    const { handler } = harness();
    const refused = await post(BODY, { handler, headers: {} });
    expect(refused.status).toBe(401);
    expect(refused.headers).toEqual({ "Content-Type": "application/json" });
    const sent = await post(BODY, { handler });
    expect(sent.status).toBe(200);
    expect(sent.headers).toEqual({ "Content-Type": "application/json" });
  });
});
