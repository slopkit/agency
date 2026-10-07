import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveWebhookToken } from "./ensure-webhook.ts";

describe("resolveWebhookToken", () => {
  it("prefers KIT_WEBHOOK_TOKEN", () => {
    expect(
      resolveWebhookToken({
        KIT_WEBHOOK_TOKEN: "kit",
        GITLAB_WEBHOOK_TOKEN: "group",
      }),
    ).toBe("kit");
  });

  it("falls back to GITLAB_WEBHOOK_TOKEN for child projects", () => {
    expect(resolveWebhookToken({ GITLAB_WEBHOOK_TOKEN: "group" })).toBe("group");
  });

  it("returns empty when neither is set", () => {
    expect(resolveWebhookToken({})).toBe("");
  });

  it("trims whitespace", () => {
    expect(resolveWebhookToken({ KIT_WEBHOOK_TOKEN: "  tok \n" })).toBe("tok");
  });
});

const script = join(
  dirname(fileURLToPath(import.meta.url)),
  "ensure-webhook.ts",
);

function run(env: Record<string, string>) {
  // Never inherit the caller's webhook secret: CI sets it, and this test
  // asserts the CLI refuses when it is absent.
  const base = { ...process.env };
  delete base.KIT_WEBHOOK_TOKEN;
  delete base.GITLAB_WEBHOOK_TOKEN;
  delete base.KIT_WEBHOOK_URL;
  return spawnSync(process.execPath, ["--experimental-strip-types", script], {
    encoding: "utf8",
    env: { ...base, ...env },
  });
}

describe("ensure-webhook CLI", () => {
  it("refuses to register a hook without a secret token", () => {
    const res = run({
      KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
      GITLAB_TOKEN: "api-token",
      CI_PROJECT_ID: "42",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("refusing to register");
  });
});
