import { describe, expect, it } from "vitest";
import {
  GitHubRequestError,
  githubFetch,
  githubPages,
  isRateLimited,
  nextLink,
} from "./http.ts";

const reply = (status: number, body: unknown = [], headers: Record<string, string> = {}) =>
  (async () => new Response(JSON.stringify(body), { status, headers })) as typeof fetch;

describe("isRateLimited", () => {
  it("recognises a 429, a 403 with the limit used up, or a retry-after", () => {
    expect(isRateLimited(429, new Headers())).toBe(true);
    expect(isRateLimited(403, new Headers({ "x-ratelimit-remaining": "0" }))).toBe(true);
    expect(isRateLimited(403, new Headers({ "retry-after": "60" }))).toBe(true);
  });

  it("leaves a plain 403 and a 403 with limit left alone", () => {
    expect(isRateLimited(403, new Headers())).toBe(false);
    expect(isRateLimited(403, new Headers({ "x-ratelimit-remaining": "4999" }))).toBe(false);
  });
});

describe("GitHubRequestError", () => {
  it("carries the status, the message line and the response headers", async () => {
    const fetchFn = reply(403, { message: "nope" }, { "Retry-After": "60", "X-RateLimit-Remaining": "0" });
    const error = await githubFetch({ token: "t", fetchFn }, { path: "/repos/o/r" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubRequestError);
    const failed = error as GitHubRequestError;
    expect(failed.status).toBe(403);
    expect(failed.message).toMatch(/^GitHub GET \/repos\/o\/r failed \(403\):/);
    expect(failed.headers.get("retry-after")).toBe("60");
    expect(failed.headers.get("x-ratelimit-remaining")).toBe("0");
  });

  it("still constructs with only a message and a status", () => {
    const error = new GitHubRequestError("gone", 404);
    expect(error.status).toBe(404);
    expect(error.headers.get("retry-after")).toBeNull();
  });
});

describe("githubPages", () => {
  const base = "https://api.github.com";

  it("ends on a tolerated status and keeps the items already collected", async () => {
    const fetchFn = (async (url: string) => {
      if (url.endsWith("page=2")) return new Response("{}", { status: 403 });
      return new Response(JSON.stringify([1, 2]), {
        status: 200,
        headers: { link: `<${base}/items?per_page=100&page=2>; rel="next"` },
      });
    }) as typeof fetch;
    expect(await githubPages({ token: "t", fetchFn }, "/items", undefined, [403, 404])).toEqual([1, 2]);
    expect(nextLink(null)).toBeNull();
  });

  it("throws on a rate-limited 403 even when 403 is tolerated", async () => {
    const fetchFn = (async (url: string) => {
      if (url.endsWith("page=2")) {
        return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      }
      return new Response(JSON.stringify([1, 2]), {
        status: 200,
        headers: { link: `<${base}/items?per_page=100&page=2>; rel="next"` },
      });
    }) as typeof fetch;
    await expect(githubPages({ token: "t", fetchFn }, "/items", undefined, [403])).rejects.toThrow(/failed \(403\)/);
  });
});
