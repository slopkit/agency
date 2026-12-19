import { describe, expect, it } from "vitest";
import { memoryAskCreateEnv } from "./memory-ask-env.ts";

const layer = { KIT_MEMORY_BACKEND: "layer" };

describe("memoryAskCreateEnv", () => {
  it("forwards the token and the runtime to a layer session", () => {
    expect(
      memoryAskCreateEnv(layer, {
        MEM_ASK_TOKEN: " eyJ.ask ",
        RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
      }),
    ).toEqual({
      MEM_ASK_TOKEN: "eyJ.ask",
      MEM_ASK_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
    });
  });

  it("prefers its own runtime over the relay's", () => {
    expect(
      memoryAskCreateEnv(layer, {
        MEM_ASK_TOKEN: "t",
        MEM_ASK_RUNTIME_URL: "http://127.0.0.1:7777",
        RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
      }),
    ).toEqual({ MEM_ASK_TOKEN: "t", MEM_ASK_RUNTIME_URL: "http://127.0.0.1:7777" });
  });

  it("forwards nothing to a session on the built-in memory", () => {
    const env = { MEM_ASK_TOKEN: "t", RIG_RUNTIME_URL: "https://r" };
    expect(memoryAskCreateEnv({}, env)).toEqual({});
    expect(memoryAskCreateEnv({ KIT_MEMORY_BACKEND: "builtin" }, env)).toEqual({});
  });

  it("forwards nothing without a token or a runtime", () => {
    expect(memoryAskCreateEnv(layer, { RIG_RUNTIME_URL: "https://r" })).toEqual({});
    expect(memoryAskCreateEnv(layer, { MEM_ASK_TOKEN: " ", RIG_RUNTIME_URL: "https://r" })).toEqual({});
    expect(memoryAskCreateEnv(layer, { MEM_ASK_TOKEN: "t" })).toEqual({});
  });
});
