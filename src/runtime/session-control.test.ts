import { afterEach, describe, expect, it, vi } from "vitest";
import { sessionControlClientFromEnv } from "./session-control.ts";

describe("sessionControlClientFromEnv", () => {
  const saved = {
    url: process.env.RIG_RUNTIME_URL,
    token: process.env.RIG_RUNTIME_TOKEN,
  };
  afterEach(() => {
    for (const [key, value] of [
      ["RIG_RUNTIME_URL", saved.url],
      ["RIG_RUNTIME_TOKEN", saved.token],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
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
    // `fromEnv` treats empty strings as absent (it does not trim, but an
    // omitted var reads as `""`).
    expect(
      sessionControlClientFromEnv({
        RIG_RUNTIME_URL: "",
        RIG_RUNTIME_TOKEN: "rt",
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
