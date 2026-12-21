import { describe, expect, it } from "vitest";
import { createLiveTaskDeps } from "./live.ts";

/** A GitLab that answers the calls the actions make, and records the writes. */
function gitlab(opts: { accessLevel: number; labels: string[]; state?: string }) {
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^\/api\/v4\/projects\/8/, "");
    const method = init.method ?? "GET";
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (method !== "GET") writes.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (path === "" && method === "GET") {
      return json({ id: 8, permissions: { project_access: { access_level: opts.accessLevel } } });
    }
    if (path === "/merge_requests/55" && method === "GET") {
      return json({
        iid: 55, id: 900, title: "t", description: "", state: opts.state ?? "opened", labels: opts.labels,
        draft: false, web_url: "u", source_branch: "s", target_branch: "main", sha: "head1",
      });
    }
    if (path === "/merge_requests/55/merge") return json({ iid: 55, state: "opened", labels: [] });
    return json({ id: 1, iid: 55, labels: [] });
  }) as unknown as typeof fetch;
  return { fetchFn, writes };
}

describe("createLiveTaskDeps act", () => {
  it("approves a design by moving draft to ready", async () => {
    const { fetchFn, writes } = gitlab({ accessLevel: 30, labels: ["kit::spec", "status::draft"] });
    const deps = createLiveTaskDeps({ env: { GITLAB_HOST: "gl.test" }, fetchFn, control: null });
    const result = await deps.act({ projectId: 8, iid: 55, token: "t", action: "approve-design" });
    expect(result).toEqual({ ok: true, message: "status::draft → status::ready" });
    expect(writes).toEqual([{ method: "PUT", path: "/merge_requests/55", body: { labels: "kit::spec,status::ready" } }]);
  });

  it("posts the note before requesting changes, and needs one", async () => {
    const { fetchFn, writes } = gitlab({ accessLevel: 40, labels: ["status::ready-for-review"] });
    const deps = createLiveTaskDeps({ env: { GITLAB_HOST: "gl.test" }, fetchFn, control: null });
    expect(await deps.act({ projectId: 8, iid: 55, token: "t", action: "request-changes" }))
      .toMatchObject({ ok: false, status: 400 });
    await deps.act({ projectId: 8, iid: 55, token: "t", action: "request-changes", note: "rename it" });
    expect(writes.map((w) => w.path)).toEqual(["/merge_requests/55/notes", "/merge_requests/55"]);
  });

  it("merges when the pipeline succeeds, at the head it read", async () => {
    const { fetchFn, writes } = gitlab({ accessLevel: 30, labels: ["status::approved"] });
    const deps = createLiveTaskDeps({ env: { GITLAB_HOST: "gl.test" }, fetchFn, control: null });
    const result = await deps.act({ projectId: 8, iid: 55, token: "t", action: "merge" });
    expect(result).toEqual({ ok: true, message: "set to merge when the pipeline succeeds" });
    expect(writes[0]?.body).toMatchObject({ sha: "head1", merge_when_pipeline_succeeds: true, auto_merge: true });
  });

  it("refuses a reporter, and stops only this task's live sessions", async () => {
    const reporter = gitlab({ accessLevel: 20, labels: [] });
    const denied = await createLiveTaskDeps({ env: { GITLAB_HOST: "gl.test" }, fetchFn: reporter.fetchFn, control: null })
      .act({ projectId: 8, iid: 55, token: "t", action: "stop" });
    expect(denied).toMatchObject({ ok: false, status: 403 });

    const deleted: string[] = [];
    const dev = gitlab({ accessLevel: 30, labels: [] });
    const deps = createLiveTaskDeps({
      env: { GITLAB_HOST: "gl.test" },
      fetchFn: dev.fetchFn,
      control: {
        list: async () => [
          { id: "a", name: "agency-8-55-developer", status: "running" },
          { id: "b", name: "agency-8-55-reviewer", status: "stopped" },
          { id: "c", name: "agency-8-555-developer", status: "running" },
        ],
        delete: async (id) => {
          deleted.push(id);
        },
      },
    });
    expect(await deps.act({ projectId: 8, iid: 55, token: "t", action: "stop" }))
      .toEqual({ ok: true, message: "stopped agency-8-55-developer" });
    expect(deleted).toEqual(["a"]);
  });
});
