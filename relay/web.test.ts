import { describe, expect, it } from "vitest";
import { renderRelayDashboard, renderStartResult } from "./web.ts";

const VIEW = {
  commit: "abc123",
  runtimeUrl: "https://rig.example",
  sessions: [],
  events: [],
  logs: [],
};

const NAMES = [
  { name: "GITLAB_TOKEN", present: true },
  { name: "KIT_MEMORY_GROUP", present: true },
  { name: "FLUE_DATABASE_URL", present: true },
  { name: "RIG_RUNTIME_URL+RIG_RUNTIME_TOKEN", present: true },
  { name: "DEEPSEEK_API_KEY", present: false },
  { name: "BRAVE_API_KEY", present: false },
  { name: "GITLAB_WEBHOOK_TOKEN", present: true },
  { name: "KIT_OPERATOR_REPO_URL", present: false },
  { name: "ANTHROPIC_API_KEY+OPENAI_API_KEY", present: false },
];

describe("renderRelayDashboard — operator start panel", () => {
  it("renders the form with the projects it was given", () => {
    const html = renderRelayDashboard({
      ...VIEW,
      operator: {
        projects: [
          { id: "102", path: "slopkit/agency", name: "agency" },
          { id: "7", path: "slopkit/rig", name: "rig" },
        ],
        env: NAMES,
      },
    });
    expect(html).toContain('method="post" action="/api/operator/start"');
    expect(html).toContain('<option value="102">slopkit/agency</option>');
    expect(html).toContain('<option value="7">slopkit/rig</option>');
    // The MR picker starts empty: a project-only start is a real choice.
    expect(html).toContain('<option value="">project only</option>');
  });

  it("lists all nine readiness names and marks the missing ones", () => {
    const html = renderRelayDashboard({
      ...VIEW,
      operator: { projects: [], env: NAMES },
    });
    for (const row of NAMES) expect(html).toContain(row.name);
    expect(html).toContain("DEEPSEEK_API_KEY (missing)");
    expect(html).toContain("BRAVE_API_KEY (missing)");
    expect(html).not.toContain("GITLAB_TOKEN (missing)");
  });

  it("says a project-only start cannot reply on an MR", () => {
    const html = renderRelayDashboard({
      ...VIEW,
      operator: { projects: [], env: NAMES },
    });
    expect(html).toContain("A project-only start cannot reply on an MR");
  });

  it("shows the list error instead of an empty picker that looks normal", () => {
    const html = renderRelayDashboard({
      ...VIEW,
      operator: {
        projects: [],
        env: NAMES,
        error: "GitLab said 500",
      },
    });
    expect(html).toContain("GitLab said 500");
    expect(html).toContain("no projects loaded");
  });

  it("renders without panel data (no operator key)", () => {
    const html = renderRelayDashboard(VIEW);
    expect(html).toContain("Start an operator session");
    expect(html).toContain("no projects loaded");
  });

  it("escapes script-shaped values in projects, errors and ids", () => {
    const html = renderRelayDashboard({
      ...VIEW,
      operator: {
        projects: [
          {
            id: "1",
            path: "<script>alert(1)</script>",
            name: "<script>alert(2)</script>",
          },
        ],
        env: [{ name: "<script>alert(3)</script>", present: false }],
        error: "<script>alert(4)</script>",
      },
    });
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;script&gt;alert(4)&lt;/script&gt;");
  });
});

describe("renderStartResult", () => {
  it("links the session the start produced", () => {
    const html = renderStartResult({
      action: "create",
      name: "agency-operator-47-102",
      id: "sess-1",
      sessionUrl: "https://rig.example/sessions/agency-operator-47-102",
    });
    expect(html).toContain("agency-operator-47-102");
    expect(html).toContain(
      'href="https://rig.example/sessions/agency-operator-47-102"',
    );
    expect(html).toContain('href="/debug"');
  });

  it("escapes a script-shaped session name", () => {
    const html = renderStartResult({
      action: "prompt",
      name: "<script>alert(1)</script>",
      id: "\"><img src=x onerror=alert(2)>",
      sessionUrl: "javascript:alert(3)",
    });
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain('href="javascript:');
  });
});
