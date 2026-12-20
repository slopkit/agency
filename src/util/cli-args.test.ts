import { describe, expect, it } from "vitest";
import { cliFlags, flagValue } from "./cli-args.ts";

describe("cliFlags", () => {
  it("reads a space-separated value and moves past it", () => {
    const flags: Array<[string, string | undefined]> = [];
    for (const { flag, value } of cliFlags(["--tag", "latest", "--role", "developer"])) {
      flags.push([flag, value()]);
    }
    expect(flags).toEqual([
      ["--tag", "latest"],
      ["--role", "developer"],
    ]);
  });

  it("reads an inline value without consuming the next argument", () => {
    const flags: Array<[string, string | undefined]> = [];
    for (const { flag, value } of cliFlags(["--tag=latest", "--role", "developer"])) {
      flags.push([flag, value()]);
    }
    expect(flags).toEqual([
      ["--tag", "latest"],
      ["--role", "developer"],
    ]);
  });

  it("keeps the whole argument for an error message", () => {
    const [only] = [...cliFlags(["--nope=1"])];
    expect(only?.arg).toBe("--nope=1");
    expect(only?.flag).toBe("--nope");
  });

  it("answers undefined when a trailing flag has no value", () => {
    const [only] = [...cliFlags(["--tag"])];
    expect(only?.value()).toBeUndefined();
  });

  it("leaves the next argument alone when value() is not called", () => {
    const flags = [...cliFlags(["--apply", "--project", "7"])];
    expect(flags.map((f) => f.flag)).toEqual(["--apply", "--project", "7"]);
  });
});

describe("flagValue", () => {
  it("finds either spelling", () => {
    expect(flagValue(["--group", "slopkit"], "group")).toBe("slopkit");
    expect(flagValue(["--group=slopkit"], "group")).toBe("slopkit");
  });

  it("answers undefined for an absent or valueless flag", () => {
    expect(flagValue(["--hours", "24"], "group")).toBeUndefined();
    expect(flagValue(["--group"], "group")).toBeUndefined();
  });

  it("prefers the space spelling when both appear", () => {
    expect(flagValue(["--group=slopkit", "--group", "other"], "group")).toBe(
      "other",
    );
    expect(flagValue(["--group", "other", "--group=slopkit"], "group")).toBe(
      "other",
    );
  });
});
