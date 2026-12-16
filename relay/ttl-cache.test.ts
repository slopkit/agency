import { describe, expect, it } from "vitest";
import { createTtlCache } from "./ttl-cache.ts";

describe("createTtlCache", () => {
  it("serves a value inside the TTL and expires it after", () => {
    let now = 1_000;
    const cache = createTtlCache<string>(100, () => now);
    cache.set("a", "one");
    expect(cache.get("a")).toBe("one");
    now += 100;
    expect(cache.get("a")).toBe("one");
    now += 1;
    expect(cache.get("a")).toBeUndefined();
  });

  it("uses explicit moments when a caller already read the clock", () => {
    const cache = createTtlCache<string>(100);
    cache.set("a", "one", 1_000);
    expect(cache.get("a", 1_100)).toBe("one");
    expect(cache.get("a", 1_101)).toBeUndefined();
  });
});
