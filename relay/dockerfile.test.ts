import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The relay image lists its files one by one, so a new module that `server.ts`
 * or `env-deps.ts` imports and the Dockerfile forgets is a crash at startup —
 * the container dies while the deploy job still reports success, and the review
 * app answers 503 until someone reads the pod log. This pins the two lists
 * together.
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

function localImports(file: string): string[] {
  const source = readFileSync(join(ROOT, file), "utf8");
  return [...source.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]);
}

describe("relay/Dockerfile copies what the relay loads at startup", () => {
  it("copies every relay module `server.ts` and `env-deps.ts` import", () => {
    const sources = copiedSources(readFileSync(join(ROOT, "Dockerfile"), "utf8"));
    const missing = ["server.ts", "env-deps.ts"]
      .flatMap(localImports)
      // `../src/...` comes in with `COPY src ./src`.
      .filter((spec) => !spec.startsWith("../"))
      // `./console/app.ts` is covered by `COPY relay/console`.
      .map((spec) => `relay/${spec.replace("./", "")}`)
      .filter((path) =>
        !sources.some((src) => path === src || path.startsWith(`${src}/`))
      );
    expect(missing).toEqual([]);
  });
});
