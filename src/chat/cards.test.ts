import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { cardText, registered, setSession } from "./fake-kit.ts";
// Rig compiles this module, so `tsc` here does not.
// @ts-expect-error -- no `jsx` in this project's tsconfig
import "./cards.tsx";

const REPO = "https://gitlab.example.com/slopkit/agency";

describe("session page cards", () => {
  beforeEach(() => setSession({ repoHref: REPO }));

  it("only name tools that exist", () => {
    const dir = new URL("../tools/", import.meta.url);
    const sources = readdirSync(dir)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => readFileSync(new URL(file, dir), "utf8"))
      .join("\n");
    expect(registered.size).toBe(10);
    for (const name of registered.keys()) expect(sources).toContain(`name: "${name}"`);
  });

  it("links a comment to its note", () => {
    expect(
      cardText("mr_comment", { body: "cap the backoff" }, { posted: true, noteId: 7, mrIid: 42 }),
    ).toBe(`[!42 · note 7](${REPO}/-/merge_requests/42#note_7) posted cap the backoff`);
  });

  it("prefers the link the tool returned", () => {
    const webUrl = "https://github.com/acme/site/pull/9";
    expect(cardText("mr_merge", {}, { merged: true, webUrl })).toBe(`[!9](${webUrl}) merged`);
  });

  it("falls back to the merge request of the session", () => {
    setSession({ repoHref: REPO, context: [["CI_MERGE_REQUEST_IID", "42"]] });
    expect(cardText("mr_set_status", { to: "in-review" }, { from: "ready", to: "in-review" })).toBe(
      `[!42](${REPO}/-/merge_requests/42) status ready → status in-review`,
    );
  });

  it("shows why a call failed", () => {
    expect(cardText("mr_ask_human", { question: "Which?" }, { error: "no such MR" })).toContain(
      "error: no such MR",
    );
  });

  it("lists what a draft and a push contain", () => {
    expect(
      cardText("mr_open_draft", { kind: "task", title: "Cap", paths: ["a.ts"] }, { mrIid: 57 }),
    ).toBe(`[!57 Cap](${REPO}/-/merge_requests/57) draft kind task 1 file a.ts`);
    expect(
      cardText(
        "git_push_branch",
        { commitMessage: "fix: cap", paths: ["a.ts"], branch: "task/x" },
        { sha: "a1b2c3d4e5" },
      ),
    ).toBe("task/x a1b2c3d fix: cap a.ts");
  });

  it("lists the plans a spec was split into", () => {
    expect(
      cardText(
        "spec_split_to_plans",
        { specSlug: "s", items: [{ kind: "epic", slug: "e", title: "E" }] },
        { committed: true },
      ),
    ).toBe("s → 1 plan committed epic E  ·  e");
  });
});
