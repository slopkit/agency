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
 * throws, so the route answers 503 instead of a wrong 403; the rule for that
 * split lives in the shared GitHub request module.
 */
import { GitHubRequestError, githubPages, isRateLimited } from "../github/http.ts";

type OrgMembership = {
  state?: string;
  role?: string;
  organization?: { id?: unknown; login?: unknown };
};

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
  let memberships: OrgMembership[];
  try {
    memberships = await githubPages<OrgMembership>(
      { apiUrl: input.apiUrl, token: input.token, fetchFn },
      "/user/memberships/orgs?state=active&per_page=100",
      (page) => Array.isArray(page) ? page as OrgMembership[] : [],
      [403, 404],
    );
  } catch (error) {
    if (!(error instanceof GitHubRequestError)) throw error;
    if (isRateLimited(error.status, error.headers)) {
      throw new Error(`GitHub membership check: rate limit (HTTP ${error.status})`);
    }
    throw new Error(`GitHub membership check: HTTP ${error.status}`);
  }
  for (const m of memberships) {
    const id = Number(m.organization?.id);
    const login = m.organization?.login;
    if (m.state === "active" && m.role === "admin" && Number.isSafeInteger(id) && id > 0 && typeof login === "string") {
      owned.set(id, login.toLowerCase());
    }
  }
  return owned;
}
