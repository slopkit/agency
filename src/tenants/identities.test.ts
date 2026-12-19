import { describe, expect, it } from "vitest";
import { isMachineUsername } from "../agents/identities.ts";
import { parseAgentMentions } from "../dispatch/mentions.ts";
import { envForgeConnection } from "./env-tenant.ts";
import {
  identityFor,
  isMachineActor,
  mentionHandle,
  ownAccount,
  serviceIdentity,
  summonedRoles,
} from "./identities.ts";
import type { ForgeConnection } from "./types.ts";

const base = {
  tenantId: "acme",
  apiUrl: "https://api.github.com",
  webUrl: "https://github.com",
} as const;

const single: ForgeConnection = {
  ...base,
  id: "gh",
  forge: "github",
  identityMode: "single",
  shared: { username: "agency[bot]", tokenRef: "bao://t/acme/app#key" },
};

const perRole: ForgeConnection = {
  ...base,
  id: "gh-roles",
  forge: "github",
  identityMode: "per-role",
  shared: undefined,
  service: { username: "agency[bot]", tokenRef: "bao://t/acme/app#key" },
  roles: {
    reviewer: { username: "agency-reviewer[bot]", tokenRef: "bao://t/acme/reviewer#key" },
    planner: { username: "agency-planner[bot]", tokenRef: "bao://t/acme/planner#key" },
  },
};

describe("identityFor", () => {
  it("gives every role the shared identity in single mode", () => {
    expect(identityFor(single, "reviewer")?.username).toBe("agency[bot]");
    expect(identityFor(single, "janitor")?.username).toBe("agency[bot]");
  });

  it("gives each role its own identity otherwise", () => {
    expect(identityFor(perRole, "reviewer")?.username).toBe("agency-reviewer[bot]");
    expect(identityFor(perRole, "janitor")).toBeUndefined();
    expect(serviceIdentity(perRole)?.username).toBe("agency[bot]");
    expect(serviceIdentity(single)?.username).toBe("agency[bot]");
  });
});

describe("ownAccount", () => {
  it("names the role for a role account and null for shared ones", () => {
    expect(ownAccount(perRole, "agency-reviewer[bot]")).toEqual({ role: "reviewer" });
    expect(ownAccount(perRole, "Agency-Reviewer")).toEqual({ role: "reviewer" });
    expect(ownAccount(perRole, "agency[bot]")).toEqual({ role: null });
    expect(ownAccount(single, "agency[bot]")).toEqual({ role: null });
    expect(ownAccount(single, "alice")).toBeNull();
    expect(ownAccount(single, undefined)).toBeNull();
  });

  it("counts a forge-flagged bot as a machine", () => {
    expect(isMachineActor(single, { username: "dependabot[bot]", bot: true })).toBe(true);
    expect(isMachineActor(single, { username: "alice" })).toBe(false);
    expect(isMachineActor(single, null)).toBe(false);
  });

  it("matches today's machine-name rule on the env connection", () => {
    const env = envForgeConnection({});
    for (const name of [
      "bot-reviewer", "bot-operator", "kit-relay", "group_158_bot_abc",
      "project_42_bot", "build_bot", "alice", "robotnic", "wsosnowski", "bot-nobody",
    ]) {
      // `bot-nobody` is the one deliberate difference: today any `bot-*` name
      // reads as ours; the connection knows exactly which accounts it has.
      const expected = name === "bot-nobody" ? false : isMachineUsername(name);
      expect([name, isMachineActor(env, { username: name })]).toEqual([name, expected]);
    }
  });
});

describe("summonedRoles", () => {
  it("reads @identity role and /agency role in single mode", () => {
    expect(mentionHandle("agency[bot]")).toBe("agency");
    expect(summonedRoles(single, "@agency reviewer please look")).toEqual(["reviewer"]);
    expect(summonedRoles(single, "hey @agency: planner, then\n/agency tester")).toEqual(["planner", "tester"]);
    expect(summonedRoles(single, "@agency thanks")).toEqual([]);
    expect(summonedRoles(single, "mail me@agency reviewer")).toEqual([]);
    expect(summonedRoles(single, "use /agency reviewer inline")).toEqual([]);
    expect(summonedRoles(single, "@agency-reviewer")).toEqual([]);
  });

  it("adds role-account mentions in per-role mode, in order, without repeats", () => {
    expect(summonedRoles(perRole, "@agency-reviewer then @agency planner and @agency-reviewer"))
      .toEqual(["reviewer", "planner"]);
  });

  it("matches parseAgentMentions on the env connection", () => {
    const env = envForgeConnection({});
    for (const body of [
      "@bot-reviewer please look",
      "cc @bot-planner and @bot-developer, then @bot-planner again",
      "[@bot-tester](https://gitlab.example/bot-tester) run it",
      "[Tess](https://gitlab.example/bot-tester)",
      "@bot-debugger is not dispatchable",
      "@bot-reviewer-x is someone else",
      "no mentions here",
    ]) {
      expect([body, summonedRoles(env, body)]).toEqual([body, parseAgentMentions(body)]);
    }
  });
});
