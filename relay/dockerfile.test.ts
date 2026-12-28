import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The relay image lists its files one by one, so a new module that `server.ts`
 * reaches and the Dockerfile forgets is a crash at startup — the container dies
 * while the deploy job still reports success, and the review app answers 503
 * until someone reads the pod log. This pins the two lists together, following
 * the server's imports through the relay modules it pulls in.
 */
const ROOT = import.meta.dirname;

/** Source paths every `COPY` in the Dockerfile brings into the image. */
function copiedSources(dockerfile: string): string[] {
  const instructions = dockerfile.replace(/\\\n/g, " ").split("\n");
  const sources: string[] = [];
  for (const line of instructions) {
    const parts = line.trim().split(/\s+/);
    if (parts[0]?.toUpperCase() !== "COPY") continue;
    // The last argument is the destination; the rest are sources.
    sources.push(...parts.slice(1, -1));
  }
  return sources;
}

/** The local import specifiers of one file, as written. */
function localImports(file: string): string[] {
  const source = readFileSync(join(ROOT, file), "utf8");
  return [...source.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]);
}

/**
 * Every relay module `entry` reaches through its own local imports, as paths
 * relative to `relay/`. `../src/...` is skipped: it comes in with `COPY src`.
 */
function relayModules(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift() as string;
    for (const spec of localImports(file)) {
      if (!spec.endsWith(".ts")) continue;
      const path = posix.normalize(posix.join(posix.dirname(file), spec));
      if (path.startsWith("..") || seen.has(path)) continue;
      seen.add(path);
      queue.push(path);
    }
  }
  return [...seen].sort();
}

const copiedRelayFiles = (): string[] =>
  copiedSources(readFileSync(join(ROOT, "Dockerfile"), "utf8"))
    .filter((src) => src.startsWith("relay/"))
    .map((src) => src.slice("relay/".length));

describe("relay/Dockerfile copies what the server imports", () => {
  it("copies every relay module server.ts reaches", () => {
    const copied = copiedSources(readFileSync(join(ROOT, "Dockerfile"), "utf8"));
    const missing = relayModules("server.ts")
      .map((path) => `relay/${path}`)
      .filter(
        (path) =>
          !copied.some((src) => path === src || path.startsWith(`${src}/`)),
      );
    expect(missing).toEqual([]);
  });

  it("walks past the server's own imports", () => {
    // The gap this closes: `prompts.ts` is reached through `dispatch.ts`, so a
    // list built from the server's direct imports shipped an image that died on
    // `ERR_MODULE_NOT_FOUND` while `deploy_review` reported success.
    const direct = localImports("server.ts")
      .filter((spec) => spec.endsWith(".ts"))
      .map((spec) => posix.normalize(spec.slice(2)));
    expect(relayModules("server.ts").some((path) => !direct.includes(path)))
      .toBe(true);
  });

  it("is reading the files the image really ships", () => {
    // `console/` is copied as a directory, so its modules are covered too.
    expect(copiedRelayFiles()).toContain("console");
    expect(relayModules("server.ts")).toContain("console/app.ts");
  });

  it("copies the dispatch directory as a directory", () => {
    expect(copiedRelayFiles()).toContain("agent-dispatch");
    for (
      const path of [
        "agent-dispatch/dispatcher.ts",
        "agent-dispatch/ci.ts",
        "agent-dispatch/note.ts",
        "agent-dispatch/open.ts",
        "agent-dispatch/update.ts",
        "agent-dispatch/reopen.ts",
        "agent-dispatch/close.ts",
        "agent-dispatch/merge.ts",
        "agent-dispatch/wipe.ts",
        "agent-dispatch/shared.ts",
        "agent-dispatch/types.ts",
      ]
    ) {
      expect(relayModules("server.ts"), path).toContain(path);
    }
  });

  it("copies the route directory as a directory", () => {
    expect(copiedRelayFiles()).toContain("routes");
    for (
      const path of [
        "reply.ts",
        "webhook.ts",
        "connection-handlers.ts",
        "routes/types.ts",
        "routes/health.ts",
        "routes/events.ts",
        "routes/redrive.ts",
        "routes/operator.ts",
        "routes/connections.ts",
      ]
    ) {
      expect(relayModules("server.ts"), path).toContain(path);
    }
  });
});
