import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSlopkitConfig } from "./load.ts";
import { DEFAULT_MODEL } from "./model.ts";

describe("loadSlopkitConfig", () => {
  it("returns defaults when .slopkit/config is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    const cfg = await loadSlopkitConfig(root, {});
    expect(cfg.model).toBe(DEFAULT_MODEL);
    expect(cfg.agents.scaffolder).toBe(true);
    expect(cfg.previewEnvironments).toBe(false);
    expect(cfg.sync).toEqual({ onPush: true, onWebhook: true });
  });

  it("lets FLUE_MODEL override hardcoded default when no file model", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    const cfg = await loadSlopkitConfig(root, {
      FLUE_MODEL: "anthropic/claude-sonnet-4-6",
    });
    expect(cfg.model).toBe("anthropic/claude-sonnet-4-6");
  });

  it("lets file model override FLUE_MODEL (globals apply first; file then agent)", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    await mkdir(join(root, ".slopkit"), { recursive: true });
    await writeFile(
      join(root, ".slopkit", "config.mjs"),
      'export default { model: "from-file" };\n',
      "utf8",
    );
    const cfg = await loadSlopkitConfig(root, { FLUE_MODEL: "from-env" });
    expect(cfg.model).toBe("from-file");
  });

  it("loads model from .slopkit/config.mjs when env unset", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    await mkdir(join(root, ".slopkit"), { recursive: true });
    await writeFile(
      join(root, ".slopkit", "config.mjs"),
      'export default { model: "from-file", previewEnvironments: true };\n',
      "utf8",
    );
    const cfg = await loadSlopkitConfig(root, {});
    expect(cfg.model).toBe("from-file");
    expect(cfg.previewEnvironments).toBe(true);
  });
});
