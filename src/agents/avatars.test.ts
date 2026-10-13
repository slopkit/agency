/**
 * Every identity's committed avatar must be a real PNG.
 *
 * The files are generated (`node scripts/fetch-agent-avatars.ts`) and checked
 * in, and the identity tests only assert the path — so a mangled or truncated
 * blob (e.g. a lossy text re-encode on the way into git) passes review while
 * `kit:ensure-identities` uploads garbage. Assert the PNG signature on the bytes
 * `ensure-agent-identities` actually uploads: a `<avatarPath>.b64` sidecar when
 * present, else the PNG itself.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AGENT_IDENTITIES } from "./identities.ts";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The sidecar's decoded bytes, or the PNG file when there is no sidecar. */
function committedBytes(avatarPath: string): Buffer {
  try {
    return Buffer.from(readFileSync(`${avatarPath}.b64`, "utf8").trim(), "base64");
  } catch {
    return readFileSync(avatarPath);
  }
}

describe("committed avatars", () => {
  for (const id of AGENT_IDENTITIES) {
    it(`${id.role}: ${id.avatarPath.split("/").pop()} is a real PNG`, () => {
      const buf = committedBytes(id.avatarPath);
      expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
      // A 512px Micah PNG is ~10-40 KB; anything tiny is truncated.
      expect(buf.length).toBeGreaterThan(2000);
    });
  }
});
