import { describe, expect, it } from "vitest";
import { createGitLabClient } from "../gitlab/client.ts";
import { gitLabForge } from "../forge/gitlab.ts";
import { gatherPreflight, WAKE_PATIENCE } from "./wake-context.ts";

const ENV = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "tok",
  projectId: "42",
  mrIid: 3,
};

/** The production path: the GitLab adapter over a client whose fetch is stubbed. */
function forgeOf(fetchFn: typeof fetch) {
  return gitLabForge(createGitLabClient({
    apiUrl: ENV.apiUrl,
    token: ENV.token,
    projectId: ENV.projectId,
    fetchFn,
  }));
}

type Call = { url: string; headers: Record<string, string> };

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * The wake's GitLab, answered by path. Records the URL and the header each
 * request carried, so a case can prove what was read and as whom.
 */
function stub(answers: {
  labelEvents?: unknown;
  discussions?: unknown;
  commits?: unknown;
  snapshot?: unknown;
}): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    const url = String(input);
    calls.push({
      url,
      headers: (init.headers ?? {}) as Record<string, string>,
    });
    if (url.includes("/resource_label_events")) {
      return json(answers.labelEvents ?? []);
    }
    if (url.includes("/discussions")) return json(answers.discussions ?? []);
    if (url.includes("/commits")) return json(answers.commits ?? []);
    if (/\/merge_requests\/\d+$/.test(url)) {
      return json(
        answers.snapshot ??
          { title: "A demo", labels: [], description: "" },
      );
    }
    return json({ message: "unexpected" }, 500);
  }) as typeof fetch;
  return { fetchFn, calls };
}

describe("gatherPreflight", () => {
  it("reads one MR context in four bounded requests, then decides", async () => {
    const { fetchFn, calls } = stub({
      labelEvents: [
        {
          action: "add",
          label: { name: "status::ready" },
          created_at: "2026-11-28T14:53:46.414Z",
          user: { username: "bot-planner" },
        },
      ],
      discussions: [
        {
          id: "d1",
          notes: [{
            id: 1128,
            body: "rename this helper",
            system: false,
            created_at: "2026-03-04T09:17:22.520Z",
            author: { username: "alice" },
            position: {
              old_path: "src/foo.ts",
              new_path: "src/foo.ts",
              old_line: 42,
              new_line: 42,
            },
          }],
        },
      ],
      commits: [
        {
          short_id: "86903cab",
          title: "plan: deepen",
          authored_date: "2026-11-28T14:53:42.000+00:00",
          author_name: "Hermione",
        },
      ],
      snapshot: {
        title: "One reader",
        labels: ["kit::task", "status::ready"],
        description: "",
      },
    });

    const decision = await gatherPreflight({
      forge: forgeOf(fetchFn),
      mrIid: ENV.mrIid,
      role: "developer",
      baseMessage: "Implement the plan.",
    });

    expect(calls).toHaveLength(4);
    const labelEvents = calls.find((c) => c.url.includes("/resource_label_events"))!;
    const discussions = calls.find((c) => c.url.includes("/discussions"))!;
    const commits = calls.find((c) => c.url.includes("/commits"))!;
    const snapshot = calls.find((c) => !/\/resource_label_events|\/discussions|\/commits/.test(c.url))!;

    expect(labelEvents.url).toContain("per_page=100");
    expect(discussions.url).toContain("per_page=100");
    expect(commits.url).toContain("per_page=8");
    expect(snapshot.url).toMatch(/\/merge_requests\/3$/);
    // The tools' read is a PAT; nothing here switched the scheme.
    for (const call of calls) {
      expect(call.headers["PRIVATE-TOKEN"]).toBe("tok");
    }
    expect(calls.some((c) => /\/(pipelines|jobs|trace)\b/.test(c.url))).toBe(false);

    expect(decision.skip).toBe(false);
    if (decision.skip) return;
    expect(decision.message).toContain("- Title: One reader");
    expect(decision.message).toContain("`status::ready` by bot-planner (bot)");
    expect(decision.message).toContain("src/foo.ts:42");
    expect(decision.message).toContain("rename this helper");
    expect(decision.message).toContain("86903cab plan: deepen");
  });

  it("carries the nightly re-drive into the decision and unlocks the latch", async () => {
    const { fetchFn } = stub({
      labelEvents: [{
        action: "add",
        label: { name: "status::ready" },
        created_at: "2026-11-21T02:13:32.000Z",
        user: { username: "bot-planner" },
      }],
      discussions: [{
        id: "d1",
        notes: [{
          id: 61,
          system: false,
          body: "Implementation done.",
          created_at: "2026-11-21T03:00:00.000Z",
          author: { username: "bot-developer" },
        }],
      }],
      snapshot: {
        title: "A stall the nightly names",
        labels: ["kit::task", "status::ready"],
        description: "",
      },
    });

    const plain = await gatherPreflight({
      forge: forgeOf(fetchFn),
      mrIid: ENV.mrIid,
      role: "developer",
      baseMessage: "nightly",
    });
    expect(plain.skip).toBe(true);

    const decision = await gatherPreflight({
      forge: forgeOf(fetchFn),
      mrIid: ENV.mrIid,
      role: "developer",
      baseMessage: "nightly",
      redrive: {
        statusLabel: "status::ready",
        clockAt: "2026-11-21T02:13:32.000Z",
      },
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.message).toContain("The nightly re-drive asked for this run");
    }
  });

  it("waits on the wake's policy: sixty attempts inside ten minutes", () => {
    expect(WAKE_PATIENCE.attempts).toBe(60);
    expect(WAKE_PATIENCE.maxElapsedMs).toBe(10 * 60 * 1000);
  });
});
