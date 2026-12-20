/**
 * Who may manage a hosted account `gh-<login>`: the user `login` itself, or an
 * active owner (role `admin`) of the organization `login`, asked of GitHub with
 * the signed-in person's own token. Not cached: a removed owner loses access at
 * once.
 */
export async function ownsAccount(
  input: { login: string; username: string; token: string; apiUrl: string },
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const login = input.login.trim().toLowerCase();
  if (login === input.username.trim().toLowerCase()) return true;
  const res = await fetchFn(
    `${input.apiUrl.replace(/\/+$/, "")}/user/memberships/orgs/${encodeURIComponent(login)}`,
    {
      headers: {
        authorization: `Bearer ${input.token}`,
        accept: "application/vnd.github+json",
        "user-agent": "slopkit-agency",
      },
    },
  );
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(`GitHub membership check: HTTP ${res.status}`);
  const body = await res.json() as { state?: string; role?: string };
  return body.state === "active" && body.role === "admin";
}
