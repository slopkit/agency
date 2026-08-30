import { describe, expect, it, afterEach } from "vitest";
import {
  DEFAULT_SANDBOX_ROOT,
  mrSandboxRoot,
  sandboxLayout,
  sandboxRoot,
} from "./paths.ts";

describe("sandbox paths", () => {
  const prev = process.env.KIT_AGENT_SANDBOX_ROOT;

  afterEach(() => {
    if (prev === undefined) delete process.env.KIT_AGENT_SANDBOX_ROOT;
    else process.env.KIT_AGENT_SANDBOX_ROOT = prev;
  });

  it("sandboxRoot defaults under /var/lib/kit-agent", () => {
    delete process.env.KIT_AGENT_SANDBOX_ROOT;
    expect(sandboxRoot("42", 7, "developer")).toBe(
      `${DEFAULT_SANDBOX_ROOT}/42/7/developer`,
    );
  });

  it("honors KIT_AGENT_SANDBOX_ROOT and explicit root override", () => {
    process.env.KIT_AGENT_SANDBOX_ROOT = "/tmp/kit-env";
    expect(sandboxRoot("1", 2, "planner")).toBe("/tmp/kit-env/1/2/planner");
    expect(sandboxRoot("1", 2, "planner", "/tmp/kit-explicit")).toBe(
      "/tmp/kit-explicit/1/2/planner",
    );
  });

  it("mrSandboxRoot is project/mr without role", () => {
    expect(mrSandboxRoot("9", 3, "/base")).toBe("/base/9/3");
  });

  it("sandboxLayout exposes repo, wiki, data", () => {
    expect(sandboxLayout("/base/1/2/developer")).toEqual({
      repo: "/base/1/2/developer/repo",
      wiki: "/base/1/2/developer/wiki",
      data: "/base/1/2/developer/data",
    });
  });
});
