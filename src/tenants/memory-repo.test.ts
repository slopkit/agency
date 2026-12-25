import { beforeEach, describe, expect, it, vi } from "vitest";
import { githubMemoryGroup, githubMemoryOrg, resetMemoryRepoCache } from "./memory-repo.ts";

const connection = { id: "c1", apiUrl: "https://api.github.com/" };

function answering(status: number) {
  return vi.fn(() =>
    Promise.resolve(
      status === 200
        ? Response.json({ id: 1, full_name: "acme/agency-memory", clone_url: "u" })
        : new Response("{}", { status }),
    )
  ) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

beforeEach(() => {
  resetMemoryRepoCache();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("githubMemoryOrg", () => {
  it("is the connection's namespace, else the repo's owner", () => {
    expect(githubMemoryOrg({ memoryNamespace: "mem-org" }, "acme/app")).toBe("mem-org");
    expect(githubMemoryOrg({}, "acme/app")).toBe("acme");
    expect(githubMemoryOrg({}, "12345")).toBe("");
    expect(githubMemoryOrg({}, undefined)).toBe("");
  });
});

describe("githubMemoryGroup", () => {
  it("names the org when the repo exists, and asks once an hour", async () => {
    const fetchFn = answering(200);
    let now = 0;
    const ask = () => githubMemoryGroup({ connection, repo: "acme/app", token: "t", fetchFn, now: () => now });
    expect(await ask()).toBe("acme");
    now = 59 * 60_000;
    expect(await ask()).toBe("acme");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 61 * 60_000;
    await ask();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("names none while the repo is missing, and looks again after five minutes", async () => {
    const fetchFn = answering(404);
    let now = 0;
    const ask = () => githubMemoryGroup({ connection, repo: "acme/app", token: "t", fetchFn, now: () => now });
    expect(await ask()).toBe("");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("npm run memory:init -- acme"));
    now = 4 * 60_000;
    await ask();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now = 6 * 60_000;
    await ask();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("names none when the lookup fails or there is no token", async () => {
    expect(await githubMemoryGroup({ connection, repo: "acme/app", token: "t", fetchFn: answering(500) })).toBe("");
    expect(await githubMemoryGroup({ connection, repo: "other/app", token: "", fetchFn: answering(200) })).toBe("");
  });
});
