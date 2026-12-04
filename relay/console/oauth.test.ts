import { describe, expect, it } from "vitest";
import { fetchCurrentUser, type OAuthConfig } from "./oauth.ts";

const config: OAuthConfig = {
  baseUrl: "https://gitlab.example",
  clientId: "console",
  clientSecret: "secret",
  origin: "https://relay.example",
};

type Call = {
  url: string;
  authorization: string | null;
  accept: string | null;
  /** The shared request shape's abort signal, absent before it was adopted. */
  signal?: AbortSignal | null;
};

/** A fetch that records the call and answers the signed-in user. */
function stubFetch(calls: Call[]) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      authorization: headers.get("authorization"),
      accept: headers.get("accept"),
      signal: init?.signal,
    });
    return new Response(
      JSON.stringify({ id: 7, username: "person", name: "A Person" }),
      { status: 200 },
    );
  }) as typeof fetch;
}

describe("console sign-in's user lookup", () => {
  it("reads the signed-in user through the shared request budget", async () => {
    // Sign-in is the console's first GitLab read; before the shape reached it,
    // a stalled instance held the person on a blank page with no abort.
    const calls: Call[] = [];
    const user = await fetchCurrentUser(
      config,
      "person-token",
      stubFetch(calls),
    );

    expect(user).toEqual({ id: 7, username: "person", name: "A Person" });
    expect(calls[0]?.url).toBe("https://gitlab.example/api/v4/user");
    expect(calls[0]?.authorization).toBe("Bearer person-token");
    expect(calls[0]?.accept).toBe("application/json");
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps GitLab's status on a refused lookup", async () => {
    const refused = (async () => new Response("no", { status: 401 })) as
      typeof fetch;
    await expect(
      fetchCurrentUser(config, "expired", refused),
    ).rejects.toMatchObject({ name: "GitLabOAuthError", status: 401 });
  });
});
