/**
 * Flue-free web-search body. The Flue wrapper lives in `src/tools/web-search.ts`
 * and re-exports `braveSearch` so existing importers are unchanged.
 */
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

export type BraveResult = { title: string; url: string; description: string };

export async function braveSearch(
  query: string,
  opts: { apiKey: string; count?: number; fetchFn?: typeof fetch },
): Promise<{ results: BraveResult[]; error: string }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set(
    "count",
    String(Math.min(Math.max(opts.count ?? 8, 1), 20)),
  );
  const res = await fetchFn(url.toString(), {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": opts.apiKey,
    },
  });
  if (!res.ok) {
    return { results: [], error: `brave search failed: ${res.status}` };
  }
  const body = await res.json() as {
    web?: {
      results?: Array<{ title?: string; url?: string; description?: string }>;
    };
  };
  const results = (body.web?.results ?? []).map((r) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    description: r.description ?? "",
  }));
  return { results, error: "" };
}

export type WebSearchOutput = {
  results: BraveResult[];
  error: string;
};

export async function webSearch(
  _ctx: ToolContext,
  data: { query: string; count?: number },
): Promise<WebSearchOutput> {
  assertAllowed(_ctx, "web.search");
  const apiKey = process.env.BRAVE_API_KEY || "";
  if (!apiKey) {
    return { results: [], error: "BRAVE_API_KEY not configured" };
  }
  return await braveSearch(data.query, {
    apiKey,
    ...(data.count !== undefined ? { count: data.count } : {}),
  });
}
