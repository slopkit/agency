/**
 * Steps for the relay's pipeline-failure wake.
 *
 * The relay's real webhook handler from this checkout runs on a loopback port.
 * GitLab is a local HTTP server answering the merge-request, pipeline and job
 * reads, and the runtime is a recording client, so a failed pipeline webhook
 * travels through the product's own parser, GitLab readers, judgement and
 * dispatch decision. The relay log lines and the triggers it records are what a
 * person and the runtime see.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import http from "node:http";
import { createRelayHandler, type RelayDeps } from "../../relay/server.ts";
import type { RuntimeApi, TriggerInput } from "../../relay/dispatch.ts";
import {
  defaultReadMr,
  defaultReadMrPipelines,
  defaultReadRunJobs,
} from "../../relay/env-deps.ts";
import {
  jobEnv,
  listen,
  startRouteServer,
  type LocalServer,
  type Route,
} from "../support.ts";

const WEBHOOK_TOKEN = "hook-token";
const PROJECT_ID = "102";
const MR_IID = 12;
const RUN_ID = 900;
const PROJECT_PATH = `/api/v4/projects/${PROJECT_ID}`;

type PipelineRow = { id: number; status: string; web_url: string };

type WakeState = {
  servers: LocalServer[];
  labels: string[];
  pipelines: PipelineRow[];
  jobsByRun: Record<number, unknown[] | null>;
  triggers: TriggerInput[];
  logs: string[];
  responseStatus?: number;
};

function state(ctx: Context): WakeState {
  return ctx.state as unknown as WakeState;
}

function pipeline(id: number): PipelineRow {
  return {
    id,
    status: "failed",
    web_url: `https://gitlab.example/group/project/-/pipelines/${id}`,
  };
}

function gitlabRoutes(s: WakeState): Route[] {
  return [
    {
      method: "GET",
      path: `${PROJECT_PATH}/merge_requests/${MR_IID}`,
      answer: {
        json: {
          id: 7712,
          iid: MR_IID,
          title: "A red pipeline with no failed job is not a CI failure",
          description: null,
          state: "opened",
          labels: s.labels,
          draft: false,
          web_url: `https://gitlab.example/group/project/-/merge_requests/${MR_IID}`,
          source_branch: "plan/steward-a-red-pipeline-with-no-failed-job",
          target_branch: "main",
          sha: "abc123",
          has_conflicts: false,
          detailed_merge_status: "mergeable",
        },
      },
    },
    {
      method: "GET",
      path: `${PROJECT_PATH}/merge_requests/${MR_IID}/pipelines`,
      answer: () => ({ json: s.pipelines }),
    },
    {
      method: "GET",
      path: new RegExp(`^${PROJECT_PATH}/pipelines/(\\d+)/jobs$`),
      answer: (_request, match) => {
        const runId = Number(match?.[1]);
        const jobs = s.jobsByRun[runId];
        if (jobs === null) return { status: 500, json: { message: "boom" } };
        return { json: jobs ?? [] };
      },
    },
  ];
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<WakeState>;
  for (const server of current.servers ?? []) await server.close();
});

function postJson(
  base: string,
  path: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${path}`,
      { method: "POST", headers, agent: false },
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

async function startRelay(
  ctx: Context,
  opts: {
    label: string;
    pipelines: PipelineRow[];
    jobsByRun: Record<number, unknown[] | null>;
  },
): Promise<WakeState> {
  const s: WakeState = {
    servers: [],
    labels: ["kit::task", opts.label],
    pipelines: opts.pipelines,
    jobsByRun: opts.jobsByRun,
    triggers: [],
    logs: [],
  };
  const gitlab = await startRouteServer(gitlabRoutes(s));
  const env = jobEnv({
    KIT_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    GITLAB_TOKEN: "gitlab-token",
    GITLAB_PROJECT_ID: PROJECT_ID,
    CI_API_V4_URL: `${gitlab.url}/api/v4`,
    RIG_RUNTIME_URL: "https://rig.example",
    RIG_RUNTIME_TOKEN: "rig-token",
  }, { drop: ["KIT_TOKEN_DEVELOPER", "KIT_MEMORY_GROUP"] });
  const client: RuntimeApi = {
    getByName: async () => null,
    list: async () => [],
    create: async () => {
      throw new Error("the pipeline wake must trigger, not create");
    },
    prompt: async () => {
      throw new Error("the pipeline wake must trigger, not prompt");
    },
    resume: async () => {
      throw new Error("the pipeline wake must not resume");
    },
    delete: async () => {},
    trigger: async (input) => {
      s.triggers.push(input);
      return { ok: true, status: 200, session: input.sessionName };
    },
  };
  const deps: RelayDeps = {
    client,
    readMr: (opts) => defaultReadMr({ ...opts, env }),
    readMrPipelines: (opts) => defaultReadMrPipelines({ ...opts, env }),
    readRunJobs: (opts) => defaultReadRunJobs({ ...opts, env }),
    preflight: async (work) => ({
      skip: false,
      message: work.message,
      priorSuccessAt: null,
    }),
    resolveClone: async () => ({
      cloneUrl: "https://gitlab.example/group/project.git",
      branch: "plan/steward-a-red-pipeline-with-no-failed-job",
    }),
    recordSession: async () => {},
    ensureWebhook: async () => {},
    readSubscriptions: async () => [],
    eventLog: null,
    transcripts: null,
  };
  const handler = createRelayHandler(env, deps);
  const relay = await listen(async (req, res) => {
    await handler(req, res);
  });
  s.servers = [gitlab, relay];
  ctx.state = s as unknown as Record<string, unknown>;
  (ctx.state as Record<string, unknown>).relayUrl = relay.url;
  return s;
}

Given(
  "a merge request {string} at {string} with a failed pipeline whose jobs all passed",
  async (ctx: Context, _mr: string, label: string) => {
    await startRelay(ctx, {
      label,
      pipelines: [pipeline(RUN_ID), pipeline(RUN_ID - 1), pipeline(RUN_ID - 2)],
      jobsByRun: {
        [RUN_ID]: [
          { id: 11, name: "test-node", status: "success" },
          { id: 12, name: "lint", status: "skipped" },
        ],
        [RUN_ID - 1]: [{ id: 21, name: "test-node", status: "failed" }],
        [RUN_ID - 2]: [{ id: 31, name: "test-node", status: "failed" }],
      },
    });
  },
);

Given(
  "a merge request {string} at {string} with a failed pipeline holding a failed job",
  async (ctx: Context, _mr: string, label: string) => {
    await startRelay(ctx, {
      label,
      pipelines: [pipeline(RUN_ID)],
      jobsByRun: {
        [RUN_ID]: [{ id: 11, name: "test-node", status: "failed" }],
      },
    });
  },
);

Given(
  "a merge request {string} at {string} with a failed pipeline whose job read fails",
  async (ctx: Context, _mr: string, label: string) => {
    await startRelay(ctx, {
      label,
      pipelines: [pipeline(RUN_ID)],
      jobsByRun: { [RUN_ID]: null },
    });
  },
);

When(
  "the relay receives the failed pipeline webhook for run {string}",
  async (ctx: Context, run: string) => {
    const s = state(ctx);
    const payload = JSON.stringify({
      object_kind: "pipeline",
      object_attributes: {
        id: Number(run),
        pipeline_id: Number(run),
        status: "failed",
        ref: `refs/merge-requests/${MR_IID}/head`,
        sha: "abc123",
        url: `https://gitlab.example/group/project/-/pipelines/${run}`,
      },
      ref: `refs/merge-requests/${MR_IID}/head`,
      project: {
        id: Number(PROJECT_ID),
        path_with_namespace: "group/project",
        default_branch: "main",
      },
      user: { id: 1, username: "bot-reviewer" },
    });
    const original = console.log;
    const originalError = console.error;
    const lines: string[] = [];
    s.logs = lines;
    console.log = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    console.error = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    try {
      const answer = await postJson(
        String((ctx.state as Record<string, unknown>).relayUrl),
        "/hooks/gitlab",
        {
          "x-gitlab-token": WEBHOOK_TOKEN,
          "x-gitlab-event": "Pipeline Hook",
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
        },
        payload,
      );
      s.responseStatus = answer.status;
      const deadline = Date.now() + 3_000;
      while (
        !lines.some((line) =>
          line.includes(`relay: dispatched`) && line.includes("kind=pipeline")
        ) && Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(
        lines.some((line) => line.includes("kind=pipeline") &&
          line.startsWith("relay: dispatched ")),
        `relay did not finish the pipeline dispatch; logs:\n${lines.join("\n")}`,
      );
    } finally {
      console.log = original;
      console.error = originalError;
    }
  },
);

Then("the relay woke no session", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.responseStatus, 204, "the webhook must be acknowledged");
  assert.equal(s.triggers.length, 0, "no runtime trigger expected");
  assert.ok(
    s.logs.some((line) =>
      line.includes("relay: dispatched 0 session(s)") &&
      line.includes("project=102") && line.includes("kind=pipeline")
    ),
    `expected a zero-session dispatch line; logs:\n${s.logs.join("\n")}`,
  );
});

Then("the relay woke the {string} once", (ctx: Context, role: string) => {
  const s = state(ctx);
  assert.equal(s.responseStatus, 204, "the webhook must be acknowledged");
  assert.equal(s.triggers.length, 1, "one runtime trigger expected");
  const trigger = s.triggers[0];
  assert.equal(trigger.agent, `agency-${role}`);
  assert.equal(trigger.payload.role, role);
  assert.ok(
    String(trigger.payload.message).includes("pipeline failed"),
    `expected the pipeline-failed prompt in: ${trigger.payload.message}`,
  );
});

Then(
  "the relay log records the failed pipeline as {string}",
  (ctx: Context, outcome: string) => {
    const line = `relay: pipeline project=${PROJECT_ID} mr=!${MR_IID}` +
      ` status=failed ${outcome}`;
    assert.ok(
      state(ctx).logs.includes(line),
      `expected log line:\n${line}\nlogs:\n${state(ctx).logs.join("\n")}`,
    );
  },
);
