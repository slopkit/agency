import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The modules that give a layer to every image that imports them. */
const SHARED = ["role.nix", "pile-role.nix"];

describe("rust-cache layer", () => {
  it("is composed by every agency image", () => {
    for (const file of SHARED) {
      expect(readFileSync(`agents/${file}`, "utf8"), file).toContain("layers.rust-cache");
    }
    for (const agent of readdirSync("agents").filter((name) => name.startsWith("agency-"))) {
      const module = readFileSync(`agents/${agent}/default.nix`, "utf8");
      const gets = module.includes("layers.rust-cache") ||
        SHARED.some((file) => module.includes(`(import ../${file} {`));
      expect(gets, agent).toBe(true);
    }
  });

  it("makes the token optional and secret, and never stores a value", () => {
    const layer = readFileSync("layers/rust-cache/default.nix", "utf8");
    const token = layer.match(/MBX_CACHE_TOKEN = \{[\s\S]*?\};/)?.[0] ?? "";
    expect(token).toContain("required = false");
    expect(token).toContain("secret = true");
    expect(token).not.toContain("default");
  });
});
