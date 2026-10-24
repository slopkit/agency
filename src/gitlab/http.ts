/** Shared GitLab REST request shape: auth headers, status checks, JSON parse. */
export type GitLabRequestOptions = {
  apiUrl: string;
  token: string;
  path: string;
  method?: string;
  body?: unknown;
  /** Return null instead of throwing for these statuses. */
  allowStatus?: readonly number[];
  /** "none" skips JSON parsing (void/empty responses). */
  parse?: "json" | "none";
  /** Error prefix, e.g. `get MR !3`. */
  error: string;
  fetchFn?: typeof fetch;
};

export function gitlabHeaders(
  token: string,
  json = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    "PRIVATE-TOKEN": token,
    Accept: "application/json",
  };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

export async function gitlabRequest<T>(
  opts: GitLabRequestOptions,
): Promise<T | null> {
  const fetchFn = opts.fetchFn ?? fetch;
  const res = await fetchFn(`${opts.apiUrl}${opts.path}`, {
    method: opts.method ?? "GET",
    headers: gitlabHeaders(opts.token, opts.body !== undefined),
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (opts.allowStatus?.includes(res.status)) return null;
  if (!res.ok) {
    throw new Error(`${opts.error}: ${res.status} ${await res.text()}`.trim());
  }
  if (opts.parse === "none" || res.status === 204) return null;
  return await res.json() as T;
}
