import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadSlopkitConfig,
  shouldIncludeProjectDevenv,
} from "./load.ts";
import { DEFAULT_MODEL } from "./model.ts";

describe("loadSlopkitConfig", () => {
  it("returns defaults when .slopkit/config is missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    const cfg = await loadSlopkitConfig(root, {});
    expect(cfg.model).toBe(DEFAULT_MODEL);
    expect(cfg.agents.scaffolder).toBe(true);
    expect(cfg.previewEnvironments).toBe(false);
    expect(cfg.sync).toEqual({ onPush: true, onWebhook: true });
    expect(cfg.agentDevenv).toEqual({ includeProject: true });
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

  it("reads a runtime by name and refuses a URL", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    await mkdir(join(root, ".slopkit"), { recursive: true });
    const file = join(root, ".slopkit", "config.mjs");
    await writeFile(file, 'export default { model: "m", runtime: "gpu" };\n', "utf8");
    expect((await loadSlopkitConfig(root, {})).runtime).toBe("gpu");
    const other = await mkdtemp(join(tmpdir(), "slopkit-"));
    await mkdir(join(other, ".slopkit"), { recursive: true });
    await writeFile(
      join(other, ".slopkit", "config.mjs"),
      'export default { model: "m", runtime: "https://rig.example" };\n',
      "utf8",
    );
    await expect(loadSlopkitConfig(other, {})).rejects.toThrow(/registered name/);
  });

  it("loads agentDevenv includeProject and per-role overrides", async () => {
    const root = await mkdtemp(join(tmpdir(), "slopkit-"));
    await mkdir(join(root, ".slopkit"), { recursive: true });
    await writeFile(
      join(root, ".slopkit", "config.mjs"),
      `export default {
  agentDevenv: {
    includeProject: false,
    roles: { developer: { includeProject: true } },
  },
};
`,
      "utf8",
    );
    const cfg = await loadSlopkitConfig(root, {});
    expect(cfg.agentDevenv.includeProject).toBe(false);
    expect(cfg.agentDevenv.roles?.developer?.includeProject).toBe(true);
  });
});

describe("shouldIncludeProjectDevenv", () => {
  it("defaults to true when agentDevenv is unset-shaped", () => {
    expect(
      shouldIncludeProjectDevenv({ includeProject: true }, "developer"),
    ).toBe(true);
  });

  it("honors global includeProject false", () => {
    expect(
      shouldIncludeProjectDevenv({ includeProject: false }, "planner"),
    ).toBe(false);
  });

  it("lets per-role override win over global", () => {
    expect(
      shouldIncludeProjectDevenv(
        {
          includeProject: true,
          roles: { developer: { includeProject: false } },
        },
        "developer",
      ),
    ).toBe(false);
    expect(
      shouldIncludeProjectDevenv(
        {
          includeProject: false,
          roles: { developer: { includeProject: true } },
        },
        "developer",
      ),
    ).toBe(true);
  });

  it("falls back to global when role has no override", () => {
    expect(
      shouldIncludeProjectDevenv(
        {
          includeProject: false,
          roles: { reviewer: { includeProject: true } },
        },
        "tester",
      ),
    ).toBe(false);
  });
});
