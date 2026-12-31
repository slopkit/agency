/**
 * Steps for waking a waiting draft task's planner when its last blocker merges.
 *
 * The relay entry point from this checkout (`relay/server.ts`) runs on a local
 * port with a webhook token, a fake GitLab API (open draft tasks, diffs,
 * repository files, merge request context) and a fake Rig runtime (sessions
 * and agent triggers). The Scenario sends GitLab's own merge webhook, so the
 * wake a person sees in the runtime comes from the relay's real webhook
 * handler, dependency scan, preflight and dispatch, not a copy of them.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import http, { type IncomingHttpHeaders } from "node:http";
import {
  freeLoopbackPort,
  jobEnv,
  json,
  listen,
  noContent,
  readBody,
  startNode,
  type LocalServer,
} from "../support.ts";

const WEBHOOK_TOKEN = "hook-token";
const RUNTIME_TOKEN = "rig-token";
const PROJECT_ID = "42";
const PROJECT_PATH = "slopkit/agency";
const BLOCKER_IID = 12;
const BLOCKER_ID = 7712;
const BLOCKER_TITLE = "Fix the thing";
const SECOND_BLOCKER_IID = 99;
const WAITING_IID = 21;
const WAITING_ID = 9021;
const WAITING_TITLE = "The waiting task";
const WAITING_BRANCH = "feature/non-conventional-branch";
const WAITING_HEAD = "sha-21";
const PLAN_PATH = ".slopkit/plans/tasks/the-waiting-task/plan.md";
const WAITING_NOTE = "Waiting on blockers !12 and !99.";

const WAITING_PLAN = `---
title: ${WAITING_TITLE}
status: "status::draft"
kind: task
parent: an-epic
spec: a-spec
mr_iid: ${WAITING_IID}
blocked_by: ${BLOCKER_IID},${SECOND_BLOCKER_IID}
---

# ${WAITING_TITLE}
`;

type WakeRequest = {
  path: string;
  query: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
};

type DependencyState = {
  servers: LocalServer[];
  stop?: () => void;
  base?: string;
  secondBlockerState: "merged" | "opened";
  wakes: WakeRequest[];
  answer?: { status: number; body: string };
};

function state(ctx: Context): DependencyState {
  return ctx.state as unknown as DependencyState;
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<DependencyState>;
  for (const server of current.servers ?? []) await server.close();
  current.stop?.();
});

function mrRow(opts: {
  iid: number;
  id: number;
  title: string;
  state: string;
  labels: string[];
  sourceBranch: string;
  sha: string;
  description?: string;
}) {
  return {
    id: opts.id,
    iid: opts.iid,
    title: opts.title,
    description: opts.description ?? "",
    state: opts.state,
    labels: opts.labels,
    draft: opts.labels.includes("status::draft"),
    web_url:
      `https://gitlab.example/${PROJECT_PATH}/-/merge_requests/${opts.iid}`,
    source_branch: opts.sourceBranch,
    target_branch: "main",
    sha: opts.sha,
  };
}

function blockerRow() {
  return mrRow({
    iid: BLOCKER_IID,
    id: BLOCKER_ID,
    title: BLOCKER_TITLE,
    state: "merged",
    labels: ["kit::task", "status::ready-for-review"],
    sourceBranch: "plan/fix-the-thing",
    sha: "sha-12",
  });
}

function waitingRow() {
  return mrRow({
    iid: WAITING_IID,
    id: WAITING_ID,
    title: WAITING_TITLE,
    state: "opened",
    labels: ["kit::task", "status::draft"],
    sourceBranch: WAITING_BRANCH,
    sha: WAITING_HEAD,
  });
}

async function fakeGitlab(s: DependencyState): Promise<LocalServer> {
  const base = `/api/v4/projects/${PROJECT_ID}`;
  return await listen(async (req, res, request) => {
    const method = request.method;
    const path = request.path;
    if (method === "GET" && path === base) {
      return json(res, 200, {
        id: 42,
        path_with_namespace: PROJECT_PATH,
        http_url_to_repo: `https://gitlab.example/${PROJECT_PATH}.git`,
        default_branch: "main",
        web_url: `https://gitlab.example/${PROJECT_PATH}`,
      });
    }
    if (path === `${base}/hooks`) {
      if (method === "GET") return json(res, 200, []);
      if (method === "POST") return json(res, 201, { id: 1 });
    }
    if (method === "GET" && path === `${base}/merge_requests`) {
      // The dependency scan lists the project's open kit::task merge requests.
      return json(res, 200, [waitingRow()]);
    }
    if (method === "GET" && path === `${base}/merge_requests/${BLOCKER_IID}`) {
      return json(res, 200, blockerRow());
    }
    if (
      method === "GET" &&
      path === `${base}/merge_requests/${SECOND_BLOCKER_IID}`
    ) {
      return json(
        res,
        200,
        mrRow({
          iid: SECOND_BLOCKER_IID,
          id: 9099,
          title: "Earlier blocker",
          state: s.secondBlockerState,
          labels: [],
          sourceBranch: "plan/earlier-blocker",
          sha: "sha-99",
        }),
      );
    }
    if (method === "GET" && path === `${base}/merge_requests/${WAITING_IID}`) {
      return json(res, 200, waitingRow());
    }
    if (
      method === "GET" &&
      path === `${base}/merge_requests/${WAITING_IID}/diffs`
    ) {
      return json(res, 200, [{
        old_path: PLAN_PATH,
        new_path: PLAN_PATH,
        diff: "",
        new_file: true,
        deleted_file: false,
        renamed_file: false,
      }]);
    }
    if (
      method === "GET" &&
      path === `${base}/repository/files/${PLAN_PATH}`
    ) {
      if (!request.query.includes(`ref=${WAITING_HEAD}`)) {
        return json(res, 404, { message: "no file at that ref" });
      }
      return json(res, 200, {
        content: Buffer.from(WAITING_PLAN, "utf8").toString("base64"),
        encoding: "base64",
      });
    }
    if (
      method === "GET" &&
      path === `${base}/merge_requests/${WAITING_IID}/resource_label_events`
    ) {
      return json(res, 200, []);
    }
    if (
      method === "GET" &&
      path === `${base}/merge_requests/${WAITING_IID}/discussions`
    ) {
      // The planner's waiting comment is the newest post on the task, where
      // the preflight latch would normally skip a re-run.
      return json(res, 200, [{
        notes: [{
          id: 501,
          body: WAITING_NOTE,
          created_at: "2026-12-30T08:00:00Z",
          system: false,
          author: { username: "bot-planner" },
        }],
      }]);
    }
    if (
      method === "GET" &&
      path === `${base}/merge_requests/${WAITING_IID}/commits`
    ) {
      return json(res, 200, [{
        short_id: "aaaa1111",
        title: "plan: the waiting task",
        authored_date: "2026-12-30T07:00:00Z",
        author_name: "Richard",
      }]);
    }
    if (method === "PUT" && path === `${base}/merge_requests/${WAITING_IID}`) {
      return json(res, 200, waitingRow());
    }
    if (method === "PUT" && path === `${base}/merge_requests/${BLOCKER_IID}`) {
      return json(res, 200, blockerRow());
    }
    return json(res, 404, { message: `no fake GitLab route for ${method} ${path}` });
  });
}

async function fakeRuntime(s: DependencyState): Promise<LocalServer> {
  return await listen(async (req, res, request) => {
    const method = request.method;
    const path = request.path;
    if (method === "GET" && path === "/v1/sessions") {
      return json(res, 200, { sessions: [] });
    }
    if (method === "DELETE" && path.startsWith("/v1/sessions/")) {
      return noContent(res);
    }
    if (method === "POST" && path.startsWith("/v1/agents/")) {
      const body = await readBody(req);
      s.wakes.push({
        path,
        query: request.query,
        headers: request.headers,
        body: body as Record<string, unknown>,
      });
      return json(res, 200, { session: `agency-42-${WAITING_IID}-planner` });
    }
    return json(res, 404, {
      error: `no fake runtime route for ${method} ${path}`,
    });
  });
}

async function startRelay(
  ctx: Context,
  secondBlockerState: "merged" | "opened",
): Promise<void> {
  const s: DependencyState = {
    servers: [],
    secondBlockerState,
    wakes: [],
  };
  ctx.state = s as unknown as Record<string, unknown>;
  const gitlab = await fakeGitlab(s);
  const runtime = await fakeRuntime(s);
  s.servers = [gitlab, runtime];
  const port = await freeLoopbackPort();
  const env = jobEnv(
    {
      PORT: String(port),
      KIT_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
      GITLAB_TOKEN: "gitlab-token",
      CI_API_V4_URL: `${gitlab.url}/api/v4`,
      RIG_RUNTIME_URL: runtime.url,
      RIG_RUNTIME_TOKEN: RUNTIME_TOKEN,
    },
    {
      drop: [
        "DATABASE_URL",
        "FLUE_DATABASE_URL",
        "KIT_HOSTED",
        "KIT_RELAY_SCHEDULER",
        "GITLAB_HOST",
        "GITLAB_WEBHOOK_TOKEN",
      ],
    },
  );
  const { stop } = await startNode("relay/server.ts", {
    env,
    readyLine: "slopkit webhook relay on :",
    timeoutMs: 30_000,
    label: "relay",
  });
  s.stop = stop;
  s.base = `http://127.0.0.1:${port}`;
}

Given(
  "a relay with a waiting draft task whose second blocker is {string}",
  async (ctx: Context, blockerState: string) => {
    assert.ok(
      blockerState === "merged" || blockerState === "open",
      `the second blocker is merged or open, not "${blockerState}"`,
    );
    await startRelay(ctx, blockerState === "merged" ? "merged" : "opened");
  },
);

function postWebhook(base: string, body: string): Promise<{
  status: number;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}/hooks/gitlab`,
      {
        method: "POST",
        headers: {
          "x-gitlab-token": WEBHOOK_TOKEN,
          "x-gitlab-event": "Merge Request Hook",
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

When(
  "GitLab delivers the merge webhook for the first blocker",
  async (ctx: Context) => {
    const s = state(ctx);
    const payload = {
      object_kind: "merge_request",
      user: { id: 1, username: "alice" },
      project: {
        id: 42,
        path_with_namespace: PROJECT_PATH,
        default_branch: "main",
        web_url: `https://gitlab.example/${PROJECT_PATH}`,
      },
      object_attributes: {
        action: "merge",
        id: BLOCKER_ID,
        iid: BLOCKER_IID,
        title: BLOCKER_TITLE,
        state: "merged",
        action_type: "merge",
        source_branch: "plan/fix-the-thing",
        target_branch: "main",
        url:
          `https://gitlab.example/${PROJECT_PATH}/-/merge_requests/${BLOCKER_IID}`,
        merged_at: "2026-12-30T09:00:00Z",
        labels: [
          { title: "kit::task" },
          { title: "status::ready-for-review" },
        ],
      },
    };
    s.answer = await postWebhook(s.base as string, JSON.stringify(payload));
    assert.equal(
      s.answer.status,
      204,
      `the relay acks the merge webhook: ${s.answer.status} ${s.answer.body}`,
    );
    // The webhook acks before the dispatch finishes. Wait for the observable
    // outcome of the scan: a planner trigger, or (when another blocker stays
    // open) the scan's read of that blocker followed by its quiet decision.
    const gitlab = s.servers[0];
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (s.wakes.length > 0) break;
      const checkedOther = gitlab.requests.some((r) =>
        r.method === "GET" &&
        r.path ===
          `/api/v4/projects/${PROJECT_ID}/merge_requests/${SECOND_BLOCKER_IID}`
      );
      if (checkedOther && s.secondBlockerState !== "merged") break;
      await sleep(25);
    }
    if (s.secondBlockerState === "merged") {
      assert.ok(s.wakes.length > 0, "the merge reached the waiting task's planner");
    } else {
      await sleep(500);
    }
  },
);

Then(
  "the relay wakes the waiting task's planner once naming the merged blocker",
  async (ctx: Context) => {
    const s = state(ctx);
    assert.equal(
      s.wakes.length,
      1,
      `one planner wake for the waiting task: ${JSON.stringify(s.wakes)}`,
    );
    const wake = s.wakes[0]!;
    assert.ok(
      wake.path.startsWith("/v1/agents/agency-planner/webhooks/"),
      `the wake targets the planner agent: ${wake.path}`,
    );
    const query = new URLSearchParams(wake.query);
    assert.equal(
      query.get("session"),
      `agency-${PROJECT_ID}-${WAITING_IID}-planner`,
      "the session belongs to the waiting task",
    );
    assert.equal(
      query.get("workdirRef"),
      WAITING_BRANCH,
      "the session clones the waiting task's branch, found through its files",
    );
    assert.equal(wake.body.role, "planner");
    assert.equal(wake.body.mrIid, WAITING_IID);
    assert.equal(wake.body.mrId, WAITING_ID);
    assert.equal(wake.body.projectId, PROJECT_ID);
    const message = String(wake.body.message ?? "");
    assert.ok(
      message.includes(`Blocker !${BLOCKER_IID}`) &&
        message.includes(BLOCKER_TITLE) &&
        message.includes("the task is unblocked"),
      `the wake names the merged blocker and says the task is unblocked: ${message}`,
    );
    assert.ok(
      message.includes(
        `Listed blocker !${BLOCKER_IID} merged and the task is unblocked`,
      ),
      `the re-run line names the blocker merge as the reason: ${message}`,
    );
    await sleep(200);
    assert.equal(s.wakes.length, 1, "no second wake is sent");
  },
);

Then(
  "the wake describes the waiting task with its own context and no human-change claim",
  (ctx: Context) => {
    const s = state(ctx);
    const wake = s.wakes[0]!;
    const message = String(wake.body.message ?? "");
    assert.ok(
      message.includes(WAITING_TITLE),
      `the wake names the waiting task: ${message}`,
    );
    assert.ok(
      message.includes(
        `https://gitlab.example/${PROJECT_PATH}/-/merge_requests/${WAITING_IID}`,
      ),
      `the wake carries the waiting task's URL: ${message}`,
    );
    assert.ok(
      message.includes("kit::task, status::draft"),
      `the wake carries the waiting task's labels: ${message}`,
    );
    assert.ok(
      message.includes(WAITING_NOTE),
      `the wake carries the waiting task's waiting comment: ${message}`,
    );
    assert.ok(
      message.includes("plan: the waiting task"),
      `the wake carries the waiting task's commit: ${message}`,
    );
    assert.ok(
      !message.includes(
        "A human changed status/kit labels or commented since then",
      ),
      `the wake does not claim a human wrote: ${message}`,
    );
    assert.ok(
      !message.includes("Subscribed by"),
      `the wake carries no subscription line from the blocker: ${message}`,
    );
    assert.equal(
      wake.body.mrNotOpenAtWake,
      undefined,
      "the wake is not stamped with the merged blocker's state",
    );
  },
);

Then("the relay sends no wake for the waiting task", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(
    s.wakes.length,
    0,
    `no planner wake while another blocker is open: ${JSON.stringify(s.wakes)}`,
  );
});
