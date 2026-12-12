import { describe, expect, it } from "vitest";
import {
  classifyAnswer,
  pagePath,
  pageUrl,
  readStewardPage,
  stewardPageReader,
} from "./steward-page.ts";

const DATE = "2026-11-05";
const PROJECT = "slopkit/kit-memory";

/** Answers `codes` in order, then repeats the last one. */
function stubFetch(codes: (number | Error)[]) {
  const calls: string[] = [];
  const tokens: string[] = [];
  let cancelled = 0;
  let i = 0;
  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    calls.push(String(input));
    tokens.push(
      (init?.headers as Record<string, string> | undefined)?.["PRIVATE-TOKEN"] ??
        "",
    );
    const code = codes[Math.min(i++, codes.length - 1)];
    if (code instanceof Error) throw code;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("page"));
        controller.close();
      },
      cancel() {
        cancelled++;
      },
    });
    return new Response(body, { status: code });
  };
  return { fetchImpl, calls, tokens, cancelled: () => cancelled };
}

describe("classifyAnswer", () => {
  it("gives every answer one of four classes, so nothing retries by default", () => {
    expect(classifyAnswer({ status: 200 })).toBe("present");
    expect(classifyAnswer({ status: 204 })).toBe("present");
    expect(classifyAnswer({ status: 404 })).toBe("not-yet");
    // A retry cannot change these: the request or the credential is wrong.
    expect(classifyAnswer({ status: 400 })).toBe("cannot-read");
    expect(classifyAnswer({ status: 401 })).toBe("cannot-read");
    expect(classifyAnswer({ status: 403 })).toBe("cannot-read");
    expect(classifyAnswer({ status: 422 })).toBe("cannot-read");
    // These can change between attempts.
    expect(classifyAnswer({ status: 408 })).toBe("could-not-read");
    expect(classifyAnswer({ status: 429 })).toBe("could-not-read");
    expect(classifyAnswer({ status: 500 })).toBe("could-not-read");
    expect(classifyAnswer({ status: 503 })).toBe("could-not-read");
    expect(classifyAnswer({ error: "ECONNRESET" })).toBe("could-not-read");
    expect(classifyAnswer({ error: "The operation was aborted due to timeout" }))
      .toBe("could-not-read");
  });
});

describe("readStewardPage", () => {
  const read = (codes: (number | Error)[]) => {
    const stub = stubFetch(codes);
    return {
      stub,
      one: () =>
        readStewardPage({
          date: DATE,
          apiUrl: "https://gitlab.example/api/v4",
          token: "t",
          project: PROJECT,
          fetchFn: stub.fetchImpl,
        }),
    };
  };

  it("answers the path, the status and the class for a present page", async () => {
    const { one, stub } = read([200]);
    expect(await one()).toEqual({
      path: `roles/steward/daily/${DATE}.md`,
      code: "200",
      verdict: "present",
    });
    expect(stub.calls).toEqual([
      `https://gitlab.example/api/v4/projects/${
        encodeURIComponent(PROJECT)
      }/repository/files/roles%2Fsteward%2Fdaily%2F${DATE}.md/raw?ref=main`,
    ]);
  });

  it("cancels the body it does not read, so polling does not leak sockets", async () => {
    const { one, stub } = read([404]);
    expect((await one()).verdict).toBe("not-yet");
    expect(stub.cancelled()).toBe(1);
  });

  it("returns a thrown read as could-not-read rather than throwing", async () => {
    const { one } = read([new Error("ECONNRESET")]);
    expect(await one()).toEqual({
      path: `roles/steward/daily/${DATE}.md`,
      code: "ECONNRESET",
      verdict: "could-not-read",
    });
  });

  it("keeps the credential answer distinct from a missing page", async () => {
    const { one } = read([403]);
    expect(await one()).toMatchObject({ code: "403", verdict: "cannot-read" });
  });
});

describe("stewardPageReader", () => {
  it("builds the page's raw URL from the endpoint rule and the shared path", () => {
    expect(pageUrl("https://gitlab.example/api/v4", pagePath(DATE), PROJECT)).toBe(
      "https://gitlab.example/api/v4/projects/slopkit%2Fkit-memory/repository/files/roles%2Fsteward%2Fdaily%2F2026-11-05.md/raw?ref=main",
    );
  });

  it("lets CI_API_V4_URL outrank GITLAB_HOST for a CI job", async () => {
    const { fetchImpl, calls } = stubFetch([200]);
    const readPage = stewardPageReader(
      {
        GITLAB_TOKEN: "t",
        GITLAB_HOST: "session.example",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
      },
      fetchImpl,
    );
    expect((await readPage(DATE)).verdict).toBe("present");
    expect(calls[0]).toBe(pageUrl("https://pipeline.example/api/v4", pagePath(DATE), PROJECT));
  });

  it("falls back to GITLAB_HOST when the job has no CI endpoint", async () => {
    const { fetchImpl, calls } = stubFetch([200]);
    const readPage = stewardPageReader(
      { GITLAB_TOKEN: "t", GITLAB_HOST: "gitlab.example" },
      fetchImpl,
    );
    await readPage(DATE);
    expect(calls[0]).toBe(pageUrl("https://gitlab.example/api/v4", pagePath(DATE), PROJECT));
  });

  it("sends the job's own token, or the group token when it has none", async () => {
    const own = stubFetch([200]);
    await stewardPageReader(
      { GITLAB_TOKEN: "own", GITLAB_GROUP_ACCESS_TOKEN: "group" },
      own.fetchImpl,
    )(DATE);
    expect(own.tokens).toEqual(["own"]);
    const group = stubFetch([200]);
    await stewardPageReader(
      { GITLAB_GROUP_ACCESS_TOKEN: "group" },
      group.fetchImpl,
    )(DATE);
    expect(group.tokens).toEqual(["group"]);
  });
});
