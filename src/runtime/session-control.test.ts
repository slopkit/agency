import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionControlClientFromEnv } from "./session-control.ts";

describe("sessionControlClientFromEnv", () => {
  // Every test passes an explicit env object, so nothing here mutates
  // `process.env`; only the stubbed `fetch` needs restoring.
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null when the runtime env is absent", () => {
    expect(sessionControlClientFromEnv({} as NodeJS.ProcessEnv)).toBeNull();
  });

  it("returns null when only one half is set", () => {
    expect(
      sessionControlClientFromEnv({
        RIG_RUNTIME_URL: "https://rig.example",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
    expect(
      sessionControlClientFromEnv({
        RIG_RUNTIME_TOKEN: "rt",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
    expect(
      sessionControlClientFromEnv({
        RIG_RUNTIME_URL: "",
        RIG_RUNTIME_TOKEN: "rt",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
    expect(
      sessionControlClientFromEnv({
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "",
      } as NodeJS.ProcessEnv),
    ).toBeNull();
  });

  it("builds a list/delete client when the runtime env is set", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ sessions: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = sessionControlClientFromEnv({
      RIG_RUNTIME_URL: "https://rig.example",
      RIG_RUNTIME_TOKEN: "rt",
    } as NodeJS.ProcessEnv);
    expect(client).not.toBeNull();
    expect(typeof client!.list).toBe("function");
    expect(typeof client!.delete).toBe("function");
    await expect(client!.list()).resolves.toEqual([]);
    await expect(client!.delete("s1")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("surfaces a supervisor error rather than swallowing it", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("nope", { status: 500 })));
    const client = sessionControlClientFromEnv({
      RIG_RUNTIME_URL: "https://rig.example",
      RIG_RUNTIME_TOKEN: "rt",
    } as NodeJS.ProcessEnv);
    await expect(client!.list()).rejects.toThrow();
  });
});
