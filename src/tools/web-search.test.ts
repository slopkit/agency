import { describe, expect, it, vi } from "vitest";
import { braveSearch } from "./core/web-search.ts";

describe("braveSearch", () => {
  it("maps Brave API results", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          web: {
            results: [{ title: "T", url: "https://x", description: "D" }],
          },
        }),
        { status: 200 },
      )
    );
    const out = await braveSearch("q", { apiKey: "k", fetchFn: fetchFn as never });
    expect(out.results[0]).toEqual({
      title: "T",
      url: "https://x",
      description: "D",
    });
    expect(fetchFn).toHaveBeenCalledWith(
      expect.stringContaining("api.search.brave.com"),
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Subscription-Token": "k" }),
      }),
    );
  });

  it("reports non-200 responses", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 429 }));
    const out = await braveSearch("q", { apiKey: "k", fetchFn: fetchFn as never });
    expect(out.results).toEqual([]);
    expect(out.error).toContain("429");
  });
});
