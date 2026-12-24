/**
 * Who may manage a hosted account `gh-<account id>`: the signed-in user for
 * their own account (by GitHub user id), or an active owner (role `admin`) of
 * the organization with that id, asked of GitHub with the signed-in person's
 * own token. Accounts are matched by numeric id, never by login: a login can
 * be renamed and registered again by someone else. Not cached: a removed
 * owner loses access at once.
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

/** The `rel="next"` URL of a GitHub `Link` header, if any. */
function nextLink(link: string | null): string | undefined {
  for (const part of (link ?? "").split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match) return match[1];
  }
  return undefined;
}

/**
 * The accounts the signed-in person may manage, by numeric GitHub id, each
 * with its current login: their own user account and every organization they
 * are an active admin of, in one paginated listing, so a page that shows many
 * accounts asks GitHub once rather than once per account.
 */
export async function ownedAccounts(
  input: { token: string; apiUrl: string; userId: number; username: string },
  fetchFn: typeof fetch = fetch,
): Promise<Map<number, string>> {
  const owned = new Map<number, string>();
  if (Number.isSafeInteger(input.userId) && input.userId > 0) owned.set(input.userId, input.username.toLowerCase());
  let url: string | undefined =
    `${input.apiUrl.replace(/\/+$/, "")}/user/memberships/orgs?state=active&per_page=100`;
  while (url) {
    const res = await fetchFn(url, { headers: headers(input.token) });
    refuseRateLimit(res);
    if (res.status === 404 || res.status === 403) return owned;
    if (!res.ok) throw new Error(`GitHub membership check: HTTP ${res.status}`);
    const page = await res.json() as Array<{
      state?: string;
      role?: string;
      organization?: { id?: unknown; login?: unknown };
    }>;
    for (const m of Array.isArray(page) ? page : []) {
      const id = Number(m.organization?.id);
      const login = m.organization?.login;
      if (m.state === "active" && m.role === "admin" && Number.isSafeInteger(id) && id > 0 && typeof login === "string") {
        owned.set(id, login.toLowerCase());
      }
    }
    url = nextLink(res.headers.get("link"));
  }
  return owned;
}
