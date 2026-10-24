import { afterEach, describe, expect, it } from "vitest";
import type { AgentIdentity } from "../src/agents/identities.ts";
import {
  accessForRole,
  ensurePat,
  setApiFetch,
} from "./ensure-agent-identities.ts";

describe("accessForRole", () => {
  it("defaults to group maintainer", () => {
    expect(accessForRole("developer")).toEqual({ group: 40, projects: {} });
  });
  it("gives steward read-all and targeted writes", () => {
    expect(accessForRole("steward")).toEqual({
      group: 20,
      projects: { "slopkit/agency": 40, "slopkit/kit-memory": 40 },
    });
  });
  it("gives the operator group owner and no project entries", () => {
    expect(accessForRole("operator")).toEqual({ group: 50, projects: {} });
  });
  it("leaves guardian on the maintainer default", () => {
    expect(accessForRole("guardian")).toEqual({ group: 40, projects: {} });
  });
});

describe("ensurePat fails closed", () => {
  const identity = {
    role: "scaffolder",
    username: "kit-scaffolder",
    name: "Richard (scaffolder)",
    email: "kit-scaffolder@users.noreply.example",
    avatarPath: "",
    avatar: "",
    tokenVar: "KIT_TOKEN_SCAFFOLDER",
    micah: {},
  } as unknown as AgentIdentity;

  afterEach(() => {
    setApiFetch((...args) => fetch(...args));
  });

  it("refuses to mint a PAT when the variable is absent and --rotate is off", async () => {
    const posts: string[] = [];
    setApiFetch((async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(url));
      // A token that cannot read group variables: the variable reads as absent.
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch);

    await expect(ensurePat(7, identity)).rejects.toThrow(
      /KIT_TOKEN_SCAFFOLDER is missing and --rotate was not passed/,
    );
    // Nothing was minted — that is the whole point.
    expect(posts).toEqual([]);
  });

  it("names the group-variable 403 instead of minting when the read is forbidden", async () => {
    const posts: string[] = [];
    setApiFetch((async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posts.push(String(url));
      return new Response("{}", { status: 403 });
    }) as unknown as typeof fetch);

    await expect(ensurePat(7, identity)).rejects.toThrow(
      /get var KIT_TOKEN_SCAFFOLDER: 403 .*GITLAB_TOKEN/,
    );
    expect(posts).toEqual([]);
  });
});
