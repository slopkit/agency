import { describe, expect, it } from "vitest";
import {
  checkPublishFreshness,
  classifyTagAnswer,
  imageUrl,
  layerImageUrl,
  parseArgs,
  probeLine,
  run,
  workspaceRoles,
  type TagReading,
} from "./assert-publish-freshness.ts";

const START = new Date("2026-11-11T16:00:00Z");
const START_MS = START.getTime();
const SKEW_MS = 300_000;

/** A HEAD answer with the headers the registry really sends. */
function head(status: number, lastModified?: string): Response {
  const headers = new Headers();
  if (lastModified !== undefined) headers.set("last-modified", lastModified);
  return new Response(null, { status, headers });
}

describe("cardUrl", () => {
  it("reads an agent card and a layer card as name/tags/tag", () => {
    expect(imageUrl("repo.slopkit.dev", "developer", "1a2b3c4")).toBe(
      "https://repo.slopkit.dev/agents/agency-developer/tags/1a2b3c4",
    );
    expect(layerImageUrl("repo.slopkit.dev", "chromium", "1a2b3c4")).toBe(
      "https://repo.slopkit.dev/layers/chromium/tags/1a2b3c4",
    );
  });
});

describe("classifyTagAnswer", () => {
  it("reads a tag written inside this run's window as moved", () => {
    const out = classifyTagAnswer(
      { status: 200, lastModified: "Wed, 11 Nov 2026 16:20:00 GMT" },
      START_MS,
      SKEW_MS,
    );
    expect(out.verdict).toBe("moved");
    expect(out.detail).toContain("2026-11-11T16:20:00.000Z");
  });

  it("reads the three-day-old developer tag as stale, and says both times", () => {
    const out = classifyTagAnswer(
      { status: 200, lastModified: "Sun, 08 Nov 2026 07:49:54 GMT" },
      START_MS,
      SKEW_MS,
    );
    expect(out.verdict).toBe("stale");
    expect(out.detail).toContain("2026-11-08T07:49:54.000Z");
    expect(out.detail).toContain("2026-11-11T16:00:00.000Z");
    expect(out.detail).toContain("300s");
  });

  it("accepts a tag written just inside the five-minute tolerance", () => {
    const written = new Date(START_MS - SKEW_MS + 1_000).toISOString();
    expect(classifyTagAnswer({ status: 200, lastModified: written }, START_MS, SKEW_MS).verdict)
      .toBe("moved");
  });

  it("calls a tag written just outside the five-minute tolerance stale", () => {
    const written = new Date(START_MS - SKEW_MS - 1_000).toISOString();
    expect(classifyTagAnswer({ status: 200, lastModified: written }, START_MS, SKEW_MS).verdict)
      .toBe("stale");
  });

  it("accepts the commit tag an older run wrote, because the tag names the commit", () => {
    const out = classifyTagAnswer(
      { status: 200, lastModified: "Sun, 08 Nov 2026 07:49:54 GMT" },
      START_MS,
      SKEW_MS,
      true,
    );
    expect(out.verdict).toBe("already-published");
    expect(out.detail).toContain("names this commit");
  });

  it("still reds an absent or unreadable commit tag", () => {
    expect(
      classifyTagAnswer({ status: 404, lastModified: null }, START_MS, SKEW_MS, true)
        .verdict,
    ).toBe("absent");
    expect(
      classifyTagAnswer({ error: "ECONNRESET" }, START_MS, SKEW_MS, true).verdict,
    ).toBe("unreadable");
  });

  it("reads a 404 as absent", () => {
    const out = classifyTagAnswer({ status: 404, lastModified: null }, START_MS, SKEW_MS);
    expect(out.verdict).toBe("absent");
    expect(out.detail).toContain("no such tag");
  });

  it("reads a refused or cached answer as unreadable, not as a stale tag", () => {
    const out = classifyTagAnswer({ status: 503, lastModified: null }, START_MS, SKEW_MS);
    expect(out.verdict).toBe("unreadable");
    expect(out.detail).toContain("503");
  });

  it("reads a missing or unparseable last-modified as unreadable", () => {
    expect(
      classifyTagAnswer({ status: 200, lastModified: null }, START_MS, SKEW_MS).verdict,
    ).toBe("unreadable");
    expect(
      classifyTagAnswer({ status: 200, lastModified: "yesterday" }, START_MS, SKEW_MS)
        .detail,
    ).toContain("not a date");
  });

  it("reads a thrown read as unreadable, keeping the reason", () => {
    const out = classifyTagAnswer({ error: "getaddrinfo ENOTFOUND" }, START_MS, SKEW_MS);
    expect(out.verdict).toBe("unreadable");
    expect(out.detail).toContain("ENOTFOUND");
  });
});

describe("checkPublishFreshness", () => {
  const roles = ["developer", "operator"];

  it("probes both tags of every role and names the roles that did not move", async () => {
    const seen: string[] = [];
    const lines: string[] = [];
    const errors: string[] = [];
    const fetched: string[] = [];
    const fetchImpl = async (input: string | URL | Request) => {
      const url = String(input);
      fetched.push(url);
      if (url.endsWith("agency-developer/tags/latest")) {
        return head(200, "Sun, 08 Nov 2026 07:49:54 GMT");
      }
      if (url.endsWith("agency-operator/tags/latest")) {
        return head(404);
      }
      return head(200, "Wed, 11 Nov 2026 16:20:00 GMT");
    };
    const out = await checkPublishFreshness({
      host: "repo.slopkit.dev",
      roles,
      tags: ["latest", "1a2b3c4"],
      started: START,
      fetchImpl,
      log: (line) => {
        lines.push(line);
        seen.push(line);
      },
      logError: (line) => errors.push(line),
    });
    // The agent card address, spelled out: the CLI writes an agent's tag card
    // at `name/tags/tag`, like a layer's. The legacy `name@tag` card still
    // answers 200 with its 2026-11-29 timestamp, so reading it would call every
    // tag this run just wrote `stale` (publish-agents job 100799).
    expect(fetched).toEqual([
      "https://repo.slopkit.dev/agents/agency-developer/tags/latest",
      "https://repo.slopkit.dev/agents/agency-developer/tags/1a2b3c4",
      "https://repo.slopkit.dev/agents/agency-operator/tags/latest",
      "https://repo.slopkit.dev/agents/agency-operator/tags/1a2b3c4",
    ]);
    expect(fetched).toEqual([
      imageUrl("repo.slopkit.dev", "developer", "latest"),
      imageUrl("repo.slopkit.dev", "developer", "1a2b3c4"),
      imageUrl("repo.slopkit.dev", "operator", "latest"),
      imageUrl("repo.slopkit.dev", "operator", "1a2b3c4"),
    ]);
    expect(out.failures.map((f) => `${f.role}@${f.tag}:${f.verdict}`)).toEqual([
      "developer@latest:stale",
      "operator@latest:absent",
    ]);
    // Every probe's HTTP status is on its line, so a refused or cached answer
    // is distinguishable from a tag that did not move.
    expect(seen).toContain(
      "read developer@latest status=200 verdict=stale last-modified=Sun, 08 Nov 2026 07:49:54 GMT",
    );
    expect(seen).toContain("read operator@latest status=404 verdict=absent");
    expect(seen).toContain(
      "read operator@1a2b3c4 status=200 verdict=moved last-modified=Wed, 11 Nov 2026 16:20:00 GMT",
    );
    expect(errors[0]).toMatch(/^ERROR: STALE developer@latest /);
    expect(errors[1]).toBe("ERROR: ABSENT operator@latest the registry has no such tag");
  });

  it("probes a named layer under layers/, and a layer run has no roles", async () => {
    const fetched: string[] = [];
    const fetchImpl = async (input: string | URL | Request) => {
      fetched.push(String(input));
      return head(200, "Wed, 11 Nov 2026 16:20:00 GMT");
    };
    const out = await checkPublishFreshness({
      host: "repo.slopkit.dev",
      roles: [],
      layers: ["chromium"],
      tags: ["latest"],
      started: START,
      fetchImpl,
      log: () => {},
      logError: () => {},
    });
    expect(fetched).toEqual([
      "https://repo.slopkit.dev/layers/chromium/tags/latest",
    ]);
    expect(out.failures).toHaveLength(0);

    const parsed = parseArgs([
      "--started",
      "2026-11-11T16:00:00Z",
      "--layer",
      "chromium",
    ]);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.roles).toEqual([]);
    expect(parsed.layers).toEqual(["chromium"]);
  });

  it("accepts an older layer tag only when the publish reported it unchanged", async () => {
    const fetchImpl = async () =>
      head(200, "Sun, 08 Nov 2026 07:49:54 GMT");
    const base = {
      host: "repo.slopkit.dev",
      roles: [] as string[],
      layers: ["chromium"],
      tags: ["latest"],
      started: START,
      fetchImpl,
      log: () => {},
      logError: () => {},
    };
    const unchanged = await checkPublishFreshness({
      ...base,
      unchanged: ["chromium"],
    });
    expect(unchanged.failures).toHaveLength(0);
    expect(unchanged.readings[0]!.verdict).toBe("unchanged");
    // Without the CLI's own line, the same tag is the silent skip this check
    // exists to catch.
    const silent = await checkPublishFreshness(base);
    expect(silent.failures.map((f) => f.verdict)).toEqual(["stale"]);
  });

  it("counts an already-published commit tag as satisfied", async () => {
    const errors: string[] = [];
    const fetchImpl = async (input: string | URL | Request) =>
      String(input).endsWith("/tags/1a2b3c4")
        ? head(200, "Sun, 08 Nov 2026 07:49:54 GMT")
        : head(200, "Wed, 11 Nov 2026 16:20:00 GMT");
    const out = await checkPublishFreshness({
      host: "repo.slopkit.dev",
      roles: ["developer"],
      tags: ["latest", "1a2b3c4"],
      immutableTags: ["1a2b3c4"],
      started: START,
      fetchImpl,
      log: () => {},
      logError: (line) => errors.push(line),
    });
    expect(out.failures).toHaveLength(0);
    expect(errors).toHaveLength(0);
    // The same answer without the immutable tag is the retry red the review
    // asked to remove.
    const plain = await checkPublishFreshness({
      host: "repo.slopkit.dev",
      roles: ["developer"],
      tags: ["1a2b3c4"],
      started: START,
      fetchImpl,
      log: () => {},
      logError: () => {},
    });
    expect(plain.failures.map((f) => f.verdict)).toEqual(["stale"]);
  });

  it("keeps probing after a read throws, so one log names every bad tag", async () => {
    const errors: string[] = [];
    const fetchImpl = async (input: string | URL | Request) => {
      if (String(input).endsWith("agency-reviewer/tags/latest")) {
        throw new Error("fetch failed");
      }
      return head(200, "Wed, 11 Nov 2026 16:20:00 GMT");
    };
    const out = await checkPublishFreshness({
      host: "repo.slopkit.dev",
      roles: ["developer", "reviewer", "tester"],
      tags: ["latest"],
      started: START,
      fetchImpl,
      log: () => {},
      logError: (line) => errors.push(line),
    });
    expect(out.failures).toHaveLength(1);
    expect(errors[0]).toContain("ERROR: UNREADABLE reviewer@latest read failed: fetch failed");
  });

  it("prints a probe line with the HTTP status for every answer", () => {
    const reading: TagReading = {
      role: "developer",
      tag: "latest",
      answer: { status: 200, lastModified: "Wed, 11 Nov 2026 16:20:00 GMT" },
      verdict: "moved",
      detail: "last-modified 2026-11-11T16:20:00.000Z",
    };
    expect(probeLine(reading)).toBe(
      "read developer@latest status=200 verdict=moved last-modified=Wed, 11 Nov 2026 16:20:00 GMT",
    );
  });
});

describe("the command", () => {
  it("requires the run start and reads the roles from the agents tree", () => {
    expect(parseArgs([])).toEqual({
      error: "--started is required (the pipeline's creation time)",
    });
    const parsed = parseArgs(["--started", "2026-11-11T16:00:00Z"]);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.host).toBe("repo.slopkit.dev");
    expect(parsed.tags).toEqual(["latest"]);
    expect(parsed.immutableTags).toEqual([]);
    expect(parsed.skewS).toBe(300);
    // Ten today, operator included: the list the pinned check was one short of.
    expect(parsed.roles).toEqual(workspaceRoles());
    expect(parsed.roles).toContain("operator");
  });

  it("accepts both tags, the commit tag, and an explicit role list", () => {
    const parsed = parseArgs([
      "--started",
      "2026-11-11T16:00:00Z",
      "--host",
      "registry.example",
      "--tag",
      "latest",
      "--tag",
      "1a2b3c4",
      "--immutable-tag",
      "1a2b3c4",
      "--role",
      "operator",
    ]);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(parsed.host).toBe("registry.example");
    expect(parsed.tags).toEqual(["latest", "1a2b3c4"]);
    expect(parsed.immutableTags).toEqual(["1a2b3c4"]);
    expect(parsed.roles).toEqual(["operator"]);
  });

  it("exits 1 when a tag did not move and 0 when they all did", async () => {
    const stale = await run({
      args: ["--started", "2026-11-11T16:00:00Z", "--role", "developer"],
      fetchImpl: async () => head(200, "Sun, 08 Nov 2026 07:49:54 GMT"),
      log: () => {},
      logError: () => {},
    });
    expect(stale).toBe(1);

    const moved = await run({
      args: ["--started", "2026-11-11T16:00:00Z", "--role", "developer"],
      fetchImpl: async () => head(200, "Wed, 11 Nov 2026 16:20:00 GMT"),
      log: () => {},
      logError: () => {},
    });
    expect(moved).toBe(0);
  });
});
