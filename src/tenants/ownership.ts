/**
 * Who may manage a hosted account `gh-<login>`: the user `login` itself, or an
 * active owner (role `admin`) of the organization `login`, asked of GitHub with
 * the signed-in person's own token. Not cached: a removed owner loses access at
 * once.
 *
 * A plain 403 or 404 means "not an owner" (an organization that has not
 * accepted the App's "Members: read" permission answers 403 too). A rate limit
 * throws, so the route answers 503 instead of a wrong 403.
 */

const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "user-agent": "slopkit-agency",
});

/** A 429, or a 403 that says the rate limit is used up. */
function rateLimited(res: Response): boolean {
  if (res.status === 429) return true;
  return res.status === 403 &&
    (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after"));
}

function refuseRateLimit(res: Response): void {
  if (rateLimited(res)) throw new Error(`GitHub membership check: rate limit (HTTP ${res.status})`);
}

export async function ownsAccount(
  input: { login: string; username: string; token: string; apiUrl: string },
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const login = input.login.trim().toLowerCase();
  if (login === input.username.trim().toLowerCase()) return true;
  const res = await fetchFn(
    `${input.apiUrl.replace(/\/+$/, "")}/user/memberships/orgs/${encodeURIComponent(login)}`,
    { headers: headers(input.token) },
  );
  refuseRateLimit(res);
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(`GitHub membership check: HTTP ${res.status}`);
  const body = await res.json() as { state?: string; role?: string };
  return body.state === "active" && body.role === "admin";
}

/** The `rel="next"` URL of a GitHub `Link` header, if any. */
function nextLink(link: string | null): string | undefined {
  for (const part of (link ?? "").split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match) return match[1];
  }
  return undefined;
}

/**
 * The lowercased logins of every organization the signed-in person is an
 * active admin of, in one paginated listing, so a page that shows many
 * accounts asks GitHub once rather than once per account.
 */
export async function ownedOrgs(
  input: { token: string; apiUrl: string },
  fetchFn: typeof fetch = fetch,
): Promise<Set<string>> {
  const owned = new Set<string>();
  let url: string | undefined =
    `${input.apiUrl.replace(/\/+$/, "")}/user/memberships/orgs?state=active&per_page=100`;
  while (url) {
    const res = await fetchFn(url, { headers: headers(input.token) });
    refuseRateLimit(res);
    if (res.status === 404 || res.status === 403) return owned;
    if (!res.ok) throw new Error(`GitHub membership check: HTTP ${res.status}`);
    const page = await res.json() as Array<{ state?: string; role?: string; organization?: { login?: string } }>;
    for (const m of Array.isArray(page) ? page : []) {
      const login = m.organization?.login;
      if (m.state === "active" && m.role === "admin" && typeof login === "string") owned.add(login.toLowerCase());
    }
    url = nextLink(res.headers.get("link"));
  }
  return owned;
}
