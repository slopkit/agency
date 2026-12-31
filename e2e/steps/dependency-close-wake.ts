/**
 * Steps for waking a waiting draft task's planner when a listed blocker closes
 * without merging.
 *
 * The Given from `dependency-wake.ts` starts the relay on a local port with a
 * webhook token, a fake GitLab API (open draft tasks, diffs, repository files,
 * merge request context) and a fake Rig runtime (sessions and agent triggers).
 * These steps send GitLab's own close webhook, so the planner wake comes from
 * the relay's real close handler, dependency scan, preflight and dispatch.
 */
import { Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import http from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { LocalServer } from "../support.ts";

const WEBHOOK_TOKEN = "hook-token";
const PROJECT_ID = "42";
const PROJECT_PATH = "slopkit/agency";
const BLOCKER_IID = 12;
const BLOCKER_ID = 7712;
const BLOCKER_TITLE = "Fix the thing";
const UNLISTED_IID = 77;
const WAITING_IID = 21;
const WAITING_ID = 9021;
const WAITING_TITLE = "The waiting task";
const WAITING_BRANCH = "feature/non-conventional-branch";
const WAITING_NOTE = "Waiting on blockers !12 and !99.";
const LOOPBACK_WAIT_MS = 10_000;

type WakeRequest = {
  path: string;
  query: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
};

type CloseState = {
  servers: LocalServer[];
  base?: string;
  wakes: WakeRequest[];
};

function state(ctx: Context): CloseState {
  return ctx.state as unknown as CloseState;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function postWebhook(
  base: string,
  body: string,
): Promise<{ status: number; body: string }> {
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

function closePayload(opts: {
  iid: number;
  id: number;
  title: string;
  state: string;
  mergedAt: string | null;
}): string {
  return JSON.stringify({
    object_kind: "merge_request",
    user: { id: 1, username: "alice" },
    project: {
      id: 42,
      path_with_namespace: PROJECT_PATH,
      default_branch: "main",
      web_url: `https://gitlab.example/${PROJECT_PATH}`,
    },
    object_attributes: {
      action: "close",
      id: opts.id,
      iid: opts.iid,
      title: opts.title,
      state: opts.state,
      action_type: "close",
      source_branch: "plan/fix-the-thing",
      target_branch: "main",
      url:
        `https://gitlab.example/${PROJECT_PATH}/-/merge_requests/${opts.iid}`,
      merged_at: opts.mergedAt,
      labels: [
        { title: "kit::task" },
        { title: "status::ready-for-review" },
      ],
    },
  });
}

async function deliverClose(ctx: Context, payload: string): Promise<void> {
  const s = state(ctx);
  const answer = await postWebhook(s.base as string, payload);
  assert.equal(
    answer.status,
    204,
    `the relay acks the close webhook: ${answer.status} ${answer.body}`,
  );
}

function hasRequest(
  server: LocalServer,
  method: string,
  match: (path: string) => boolean,
): boolean {
  return server.requests.some((r) => r.method === method && match(r.path));
}

function waitFor(
  predicate: () => boolean,
  label: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + LOOPBACK_WAIT_MS;
    const check = (): void => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`timed out waiting for ${label}`));
        return;
      }
      setTimeout(check, 25);
    };
    check();
  });
}

When(
  "GitLab delivers the close webhook for the first blocker without merging",
  async (ctx: Context) => {
    const s = state(ctx);
    await deliverClose(
      ctx,
      closePayload({
        iid: BLOCKER_IID,
        id: BLOCKER_ID,
        title: BLOCKER_TITLE,
        state: "closed",
        mergedAt: null,
      }),
    );
    // The webhook acks before the dispatch finishes. Wait for the observable
    // outcome: the planner trigger sent for the waiting task.
    await waitFor(
      () => s.wakes.length > 0,
      "the close wake to reach the waiting task's planner",
    );
  },
);

When(
  "GitLab delivers the close webhook for a blocker no waiting task lists",
  async (ctx: Context) => {
    const s = state(ctx);
    await deliverClose(
      ctx,
      closePayload({
        iid: UNLISTED_IID,
        id: 9077,
        title: "Not a blocker",
        state: "closed",
        mergedAt: null,
      }),
    );
    // The scan reads the waiting task's plan and finds the closed merge
    // request is not listed there.
    const gitlab = s.servers[0];
    await waitFor(
      () =>
        hasRequest(
          gitlab,
          "GET",
          (path) =>
            path ===
              `/api/v4/projects/${PROJECT_ID}/merge_requests/${WAITING_IID}/diffs`,
        ),
      "the dependency scan of the waiting task",
    );
    await sleep(400);
  },
);

When(
  "GitLab delivers a close webhook for the first blocker whose change reports a merge",
  async (ctx: Context) => {
    const s = state(ctx);
    await deliverClose(
      ctx,
      closePayload({
        iid: BLOCKER_IID,
        id: BLOCKER_ID,
        title: BLOCKER_TITLE,
        state: "merged",
        mergedAt: "2026-12-30T09:00:00Z",
      }),
    );
    const runtime = s.servers[1];
    await waitFor(
      () =>
        hasRequest(runtime, "GET", (path) => path === "/v1/sessions"),
      "the closed merge request's session wipe",
    );
    await sleep(500);
  },
);

Then(
  "the relay wakes the waiting task's planner once naming the closed blocker",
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
      message.includes(
        `Blocker !${BLOCKER_IID} ("${BLOCKER_TITLE}") closed without merging`,
      ),
      `the wake names the closed blocker: ${message}`,
    );
    await sleep(200);
    assert.equal(s.wakes.length, 1, "no second wake is sent");
  },
);

Then(
  "the close wake says the task's order may need re-evaluating",
  (ctx: Context) => {
    const wake = state(ctx).wakes[0]!;
    const message = String(wake.body.message ?? "");
    assert.ok(
      message.includes("order may need re-evaluating"),
      `the wake asks for re-evaluation: ${message}`,
    );
    assert.ok(
      message.includes(
        `Listed blocker !${BLOCKER_IID} closed without merging, so the task's order may need re-evaluating`,
      ),
      `the re-run line names the close as the reason: ${message}`,
    );
    assert.ok(
      !message.includes("unblocked"),
      `the wake does not claim the task is unblocked: ${message}`,
    );
  },
);

Then(
  "the close wake describes the waiting task with no blocker context or human-change claim",
  (ctx: Context) => {
    const wake = state(ctx).wakes[0]!;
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
      `the wake carries no subscription line from the closed blocker: ${message}`,
    );
    assert.equal(
      wake.body.mrNotOpenAtWake,
      undefined,
      "the wake is not stamped with the closed blocker's state",
    );
  },
);

Then(
  "the closed merge request's sessions were wiped before the wake",
  (ctx: Context) => {
    const runtime = state(ctx).servers[1];
    const wipeAt = runtime.requests.findIndex(
      (r) => r.method === "GET" && r.path === "/v1/sessions",
    );
    const wakeAt = runtime.requests.findIndex(
      (r) => r.method === "POST" && r.path.startsWith("/v1/agents/"),
    );
    assert.ok(wipeAt >= 0, "the close wiped the closed merge request's sessions");
    assert.ok(wakeAt > wipeAt, "the wake is sent after the session wipe");
  },
);

Then(
  "the relay sends no wake for the waiting task and still wipes its sessions",
  (ctx: Context) => {
    const s = state(ctx);
    assert.equal(
      s.wakes.length,
      0,
      `no planner wake for a close nobody lists: ${JSON.stringify(s.wakes)}`,
    );
    assert.ok(
      hasRequest(
        s.servers[1]!,
        "GET",
        (path) => path === "/v1/sessions",
      ),
      "the close still wiped the closed merge request's sessions",
    );
  },
);

Then(
  "the relay sends no close wake and does not scan when the event reports a merge",
  (ctx: Context) => {
    const s = state(ctx);
    assert.equal(
      s.wakes.length,
      0,
      `no planner wake for a close event that reports a merge: ${
        JSON.stringify(s.wakes)
      }`,
    );
    const gitlab = s.servers[0]!;
    assert.ok(
      hasRequest(
        s.servers[1]!,
        "GET",
        (path) => path === "/v1/sessions",
      ),
      "the close still wiped the closed merge request's sessions",
    );
    assert.ok(
      !hasRequest(
        gitlab,
        "GET",
        (path) => path === `/api/v4/projects/${PROJECT_ID}/merge_requests`,
      ),
      "no dependency scan ran for a close event that reports a merge",
    );
  },
);
