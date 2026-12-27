/**
 * The one call shape for GitHub's REST and GraphQL APIs: the auth header, the
 * API version, a request budget and the failure text. Pagination follows the
 * `Link` header.
 */

export const GITHUB_API_URL = "https://api.github.com";
/** GitHub's web origin, the default for `KIT_FORGE_WEB_URL`. */
export const GITHUB_WEB_URL = "https://github.com";

const API_VERSION = "2022-11-28";
const DEFAULT_TIMEOUT_MS = 30_000;
/** The most pages one list walks; a hundred items each. */
const MAX_PAGES = 50;

/** A token, or a function that answers a fresh one (installation tokens expire). */
export type GitHubToken = string | (() => Promise<string>);

export type GitHubCall = {
  /** API base without a trailing slash; github.com's when absent. */
  apiUrl?: string;
  token: GitHubToken;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

export class GitHubRequestError extends Error {
  readonly status: number;
  /** The failed response's headers, looked up case-insensitively. */
  readonly headers: Headers;

  constructor(message: string, status = 0, headers: Headers = new Headers()) {
    super(message);
    this.name = "GitHubRequestError";
    this.status = status;
    this.headers = headers;
  }
}

/** A 429, or a 403 that says the rate limit is used up. */
export function isRateLimited(status: number, headers: Headers): boolean {
  if (status === 429) return true;
  return status === 403 &&
    (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after"));
}

export function apiBase(call: GitHubCall): string {
  return (call.apiUrl ?? GITHUB_API_URL).replace(/\/+$/, "");
}

async function tokenOf(token: GitHubToken): Promise<string> {
  return typeof token === "string" ? token : await token();
}

export type GitHubRequest = {
  method?: string;
  /** A path under the API base (`/repos/o/r`), or an absolute URL. */
  path: string;
  body?: unknown;
  /** Overrides the JSON accept header (`application/vnd.github.raw`). */
  accept?: string;
};

export type GitHubResponse<T> = { status: number; data: T; link: string | null };

/** One request. A non-2xx answer throws `GitHubRequestError` with its status. */
export async function githubFetch<T>(
  call: GitHubCall,
  req: GitHubRequest,
): Promise<GitHubResponse<T>> {
  const url = /^https?:\/\//.test(req.path) ? req.path : apiBase(call) + req.path;
  const method = req.method ?? "GET";
  const headers: Record<string, string> = {
    accept: req.accept ?? "application/vnd.github+json",
    authorization: `Bearer ${await tokenOf(call.token)}`,
    "x-github-api-version": API_VERSION,
    "user-agent": "slopkit-agency",
  };
  if (req.body !== undefined) headers["content-type"] = "application/json";
  const res = await (call.fetchFn ?? fetch)(url, {
    method,
    headers,
    ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
    signal: AbortSignal.timeout(call.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GitHubRequestError(
      `GitHub ${method} ${new URL(url).pathname} failed (${res.status}): ${
        text.slice(0, 300)
      }`,
      res.status,
      res.headers,
    );
  }
  let data: unknown = text;
  if (text && !req.accept?.endsWith(".raw")) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data: data as T, link: res.headers.get("link") };
}

/** The request's body; see `githubFetch`. */
export async function githubRequest<T>(
  call: GitHubCall,
  req: GitHubRequest,
): Promise<T> {
  return (await githubFetch<T>(call, req)).data;
}

/** The `rel="next"` URL of a `Link` header. */
export function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match) return match[1] ?? null;
  }
  return null;
}

/**
 * Every item of a list, page by page. `pick` takes the items out of a page
 * whose body is an object (`{ workflow_runs: [...] }`). A status in
 * `tolerateStatuses` ends the walk and keeps the items already collected; a
 * rate-limited answer still throws.
 */
export async function githubPages<T>(
  call: GitHubCall,
  path: string,
  pick?: (page: unknown) => T[],
  tolerateStatuses: readonly number[] = [],
): Promise<T[]> {
  const items: T[] = [];
  const sep = path.includes("?") ? "&" : "?";
  let next: string | null = path.includes("per_page=")
    ? path
    : `${path}${sep}per_page=100`;
  for (let page = 0; next && page < MAX_PAGES; page++) {
    let res: GitHubResponse<unknown>;
    try {
      res = await githubFetch<unknown>(call, { path: next });
    } catch (error) {
      if (!(error instanceof GitHubRequestError)) throw error;
      if (isRateLimited(error.status, error.headers)) throw error;
      if (tolerateStatuses.includes(error.status)) break;
      throw error;
    }
    items.push(...(pick ? pick(res.data) : res.data as T[]));
    next = nextLink(res.link);
  }
  return items;
}

/** One GraphQL query; GraphQL errors throw. */
export async function githubGraphql<T>(
  call: GitHubCall,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const base = apiBase(call);
  // GHES serves GraphQL at /api/graphql beside /api/v3.
  const url = base.endsWith("/api/v3")
    ? base.slice(0, -"/v3".length) + "/graphql"
    : base + "/graphql";
  const res = await githubRequest<{ data?: T; errors?: Array<{ message?: string }> }>(
    call,
    { method: "POST", path: url, body: { query, variables } },
  );
  if (res.errors?.length) {
    throw new GitHubRequestError(
      `GitHub GraphQL: ${res.errors.map((e) => e.message ?? "?").join("; ")}`,
    );
  }
  if (!res.data) throw new GitHubRequestError("GitHub GraphQL: no data");
  return res.data;
}
