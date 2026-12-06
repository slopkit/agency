import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KIT,
  STATUS,
  type AgentRole,
} from "../gitlab/labels.ts";
import {
  type KitRole,
  INDEXER_ROLE,
  OPERATOR_ROLE,
  STEWARD_ROLE,
} from "../roles.ts";

const avatarsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../identities/avatars",
);

/** Roles with a GitLab user identity (includes future debugger). */
export type IdentityRole = KitRole | "debugger";

/**
 * Fully pinned DiceBear Micah options (no seed needed — every trait is fixed).
 * Regenerate: `node scripts/fetch-agent-avatars.ts`
 */
export type MicahPin = Record<string, string | number>;

export type AgentIdentity = {
  role: IdentityRole;
  username: string;
  name: string;
  email: string;
  avatarPath: string;
  /** Public HTTPS URL for Rig `agent.avatar` and Flue identity. */
  avatar: string;
  /** Group CI/CD variable that holds this agent's PAT. */
  tokenVar: string;
  /** DiceBear Micah pins that produced avatarPath. */
  micah: MicahPin;
};

const MICAH_BASE =
  "https://api.dicebear.com/9.x/micah/png?size=512";

/** Shared “off” accessories. */
const cleanFace = {
  facialHairProbability: 0,
  glassesProbability: 0,
  earringsProbability: 0,
} as const;

function identity(
  role: IdentityRole,
  displayFirst: string,
  avatarFile: string,
  micah: MicahPin,
): AgentIdentity {
  const username = `bot-${role}`;
  return {
    role,
    username,
    name: `${displayFirst} (${role})`,
    // The agents' own domain, matching the commits the memory wiki writes as
    // `bot-<role>@slopkit.dev`; the forge host is not part of an identity.
    email: `${username}@slopkit.dev`,
    avatarPath: join(avatarsDir, avatarFile),
    avatar: `https://agency.slopkit.dev/avatars/${avatarFile}`,
    tokenVar: `KIT_TOKEN_${role.toUpperCase()}`,
    micah,
  };
}

export const AGENT_IDENTITIES: readonly AgentIdentity[] = [
  // Richard Hendricks — anxious founder, messy brown hair, teal hoodie energy
  identity("scaffolder", "Richard", "richard.png", {
    ...cleanFace,
    hair: "dougFunny",
    hairProbability: 100,
    hairColor: "ac6651",
    eyebrows: "up",
    eyes: "round",
    mouth: "nervous",
    nose: "curve",
    shirt: "crew",
    shirtColor: "6bd9e9",
    baseColor: "f9c9b6",
    backgroundColor: "e8f4f8",
  }),
  // Hermione Granger — bushy brown hair, eyelashes, purple knit vibe
  identity("planner", "Hermione", "hermione.png", {
    ...cleanFace,
    hair: "full",
    hairProbability: 100,
    hairColor: "77311d",
    eyebrows: "eyelashesUp",
    eyes: "eyes",
    mouth: "smile",
    nose: "pointed",
    shirt: "crew",
    shirtColor: "9287ff",
    baseColor: "f9c9b6",
    backgroundColor: "f3eefc",
  }),
  // Elliot Alderson — black bowl cut, black hoodie, frown
  identity("developer", "Elliot", "elliot.png", {
    ...cleanFace,
    hair: "dannyPhantom",
    hairProbability: 100,
    hairColor: "000000",
    eyebrows: "down",
    eyes: "eyes",
    mouth: "frown",
    nose: "curve",
    shirt: "crew",
    shirtColor: "000000",
    baseColor: "f9c9b6",
    backgroundColor: "eceff1",
  }),
  // Bertram Gilfoyle — long dark brown hair, lighter brown beard, smirk, black shirt
  identity("reviewer", "Gilfoyle", "gilfoyle.png", {
    glassesProbability: 0,
    earringsProbability: 0,
    hair: "full",
    hairProbability: 100,
    hairColor: "3d2314",
    facialHair: "beard",
    facialHairProbability: 100,
    facialHairColor: "8b5a2b",
    eyebrows: "down",
    eyes: "eyes",
    mouth: "smirk",
    nose: "pointed",
    shirt: "open",
    shirtColor: "000000",
    baseColor: "f9c9b6",
    backgroundColor: "f5f5f5",
  }),
  // Donna Clark — dark pixie, collared white, confident smile
  identity("tester", "Donna", "donna.png", {
    facialHairProbability: 0,
    glassesProbability: 0,
    hair: "pixie",
    hairProbability: 100,
    hairColor: "000000",
    earrings: "stud",
    earringsProbability: 100,
    earringColor: "f4d150",
    eyebrows: "up",
    eyes: "smiling",
    mouth: "smile",
    nose: "curve",
    shirt: "collared",
    shirtColor: "ffffff",
    baseColor: "f9c9b6",
    backgroundColor: "d4e6f1",
  }),
  // Barbara Gordon — red hair, round glasses, collared shirt, librarian/Oracle
  identity("documenter", "Barbara", "barbara.png", {
    facialHairProbability: 0,
    glasses: "round",
    glassesProbability: 100,
    earringsProbability: 0,
    hair: "full",
    hairProbability: 100,
    hairColor: "c0392b",
    eyebrows: "eyelashesUp",
    eyes: "eyes",
    mouth: "smile",
    nose: "curve",
    shirt: "collared",
    shirtColor: "6c3483",
    baseColor: "f9c9b6",
    backgroundColor: "fdebd0",
  }),
  // Gregory House — greying scruff, stubble, collared shirt, world-weary smirk
  identity("guardian", "House", "house.png", {
    facialHair: "beard",
    facialHairProbability: 100,
    facialHairColor: "8b7d6b",
    glassesProbability: 0,
    earringsProbability: 0,
    hair: "fonze",
    hairProbability: 100,
    hairColor: "6b7280",
    eyebrows: "down",
    eyes: "eyes",
    mouth: "smirk",
    nose: "curve",
    shirt: "collared",
    shirtColor: "374151",
    baseColor: "f9c9b6",
    backgroundColor: "e8e8e8",
  }),
  // Winston Wolf — the cleaner: slick dark hair, dark suit, calm smirk.
  identity("janitor", "Winston", "winston.png", {
    ...cleanFace,
    hair: "fonze",
    hairProbability: 100,
    hairColor: "1c1c1c",
    eyebrows: "down",
    eyes: "eyes",
    mouth: "smirk",
    nose: "pointed",
    shirt: "collared",
    shirtColor: "1f2937",
    baseColor: "f9c9b6",
    backgroundColor: "eef1f4",
  }),
  // Alfred Pennyworth — butler, greying hair, moustache, collared coat
  identity(STEWARD_ROLE, "Alfred", "alfred.png", {
    facialHair: "beard",
    facialHairProbability: 100,
    facialHairColor: "b3b3b3",
    glassesProbability: 0,
    earringsProbability: 0,
    hair: "full",
    hairProbability: 100,
    hairColor: "4a312c",
    eyebrows: "up",
    eyes: "eyes",
    mouth: "smile",
    nose: "curve",
    shirt: "collared",
    shirtColor: "2c3e50",
    baseColor: "f9c9b6",
    backgroundColor: "e8f0f2",
  }),
  // Ada Lovelace — the first programmer: dark hair, round glasses, teal collar.
  identity(INDEXER_ROLE, "Ada", "ada.png", {
    ...cleanFace,
    glasses: "round",
    glassesProbability: 100,
    hair: "full",
    hairProbability: 100,
    hairColor: "3d2314",
    eyebrows: "eyelashesUp",
    eyes: "eyes",
    mouth: "smile",
    nose: "curve",
    shirt: "collared",
    shirtColor: "0e7490",
    baseColor: "f9c9b6",
    backgroundColor: "e8f0f5",
  }),
  // Mycroft Holmes — the older Holmes brother: greying side-parted hair, grey collared shirt.
  // Runs the network and delegates; no collision with Sherlock's black hair and dark collared coat.
  identity(OPERATOR_ROLE, "Mycroft", "mycroft.png", {
    ...cleanFace,
    hair: "fonze",
    hairProbability: 100,
    hairColor: "8b7d6b",
    eyebrows: "up",
    eyes: "eyes",
    mouth: "smirk",
    nose: "pointed",
    shirt: "collared",
    shirtColor: "6b7280",
    baseColor: "f9c9b6",
    backgroundColor: "eef2f5",
  }),
  // Sherlock Holmes — dark hair, pointed features, collared coat, smirk
  identity("debugger", "Sherlock", "sherlock.png", {
    ...cleanFace,
    hair: "full",
    hairProbability: 100,
    hairColor: "000000",
    eyebrows: "up",
    eyes: "eyes",
    mouth: "smirk",
    nose: "pointed",
    shirt: "collared",
    shirtColor: "2c3e50",
    baseColor: "f9c9b6",
    backgroundColor: "ecf0f1",
  }),
] as const;

export function micahAvatarUrl(pin: MicahPin): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(pin)) {
    q.set(k, String(v));
  }
  return `${MICAH_BASE}&${q.toString()}`;
}

export function identityForRole(role: string): AgentIdentity | undefined {
  return AGENT_IDENTITIES.find((i) => i.role === role);
}

/**
 * The username an agent carried before the `bot-` rename. Only the identity
 * bootstrap reads it, so an existing `kit-*` account is renamed in place
 * instead of a second account being created beside it.
 */
export function legacyAgentUsername(role: IdentityRole): string {
  return `kit-${role}`;
}

export function isAgentUsername(username: string | undefined): boolean {
  return !!username && /^bot-[a-z0-9-]+$/i.test(username);
}

/**
 * The name a group or project access token acts under:
 * `group_<n>_bot_<name>` / `project_<n>_bot_<name>`.
 *
 * Anchored where the answer decides whether a pipeline is created from an
 * issue, because a person whose username merely contains "bot" must still sync;
 * the broader machine-name test below stays unanchored.
 */
const ACCESS_TOKEN_USERNAME = /^(?:group|project)_\d+_bot_?/i;

/**
 * Every machine account name the forge uses: access tokens, our own `bot-*`
 * roles, and the webhook acceptor's own `kit-relay` service account. Unanchored
 * on purpose — a name that merely contains the shape still reads as machinery
 * to a note-author test.
 */
const MACHINE_USERNAME =
  /(?:^|_)bot(?:_|$)|_bot_|(?:group|project)_\d+_bot_?/i;

/** The relay's own GitLab user, which is not an agent identity. */
const RELAY_USERNAME = "kit-relay";

/** Whether this name belongs to a machine account rather than a person. */
export function isMachineUsername(username: string | undefined): boolean {
  return !!username &&
    (MACHINE_USERNAME.test(username) ||
      username.toLowerCase() === RELAY_USERNAME ||
      isAgentUsername(username));
}

/**
 * Only the access-token half of {@link isMachineUsername}: our own machine
 * bookkeeping, never a `bot-*` role.
 *
 * The narrower rule is for the issue branch, which turns an event into a
 * pipeline. `isMachineUsername` matches every `bot-*` user too, so reusing it
 * there would stop the guardian's and janitor's own issue findings from being
 * mirrored.
 */
export function isAccessTokenUsername(username: string | undefined): boolean {
  return !!username && ACCESS_TOKEN_USERNAME.test(username);
}

/**
 * Pick which agent should handle an MR from kit/status labels only.
 * Dispatch also uses mentions / previous-agent; never `next::*`.
 */
export function roleFromLabels(labels: string[]): AgentRole | null {
  const set = new Set(labels);
  if (set.has(STATUS.readyForReview)) return "reviewer";
  // The documentation step's two handoffs. `documenting` is deliberately absent:
  // it is the documenter's own transient state, and dispatching on it would wake
  // the role that just wrote it.
  if (set.has(STATUS.testingDone)) return "documenter";
  if (set.has(STATUS.documented)) return "reviewer";
  if (set.has(KIT.docs)) {
    if (set.has(STATUS.changesRequested)) return "documenter";
    if (set.has(STATUS.deployApproved)) return "documenter";
    if (set.has(STATUS.testing)) return "tester";
    if (set.has(STATUS.approved)) {
      return set.has(KIT.preview) ? "tester" : "documenter";
    }
  }
  if (set.has(STATUS.testing) || set.has(STATUS.approved)) return "tester";
  if (set.has(KIT.refactor)) {
    if (
      set.has(STATUS.deployApproved) ||
      set.has(STATUS.ready) ||
      set.has(STATUS.changesRequested) ||
      set.has(STATUS.inProgress) ||
      set.has(STATUS.draft)
    ) {
      return "janitor";
    }
  }
  if (set.has(STATUS.deployApproved)) {
    return set.has(KIT.protector) ? "guardian" : "developer";
  }
  if (set.has(KIT.task)) {
    if (
      set.has(STATUS.ready) ||
      set.has(STATUS.changesRequested) ||
      set.has(STATUS.inProgress)
    ) {
      return "developer";
    }
    if (set.has(STATUS.draft)) return "planner";
  }
  if (set.has(KIT.epic) && set.has(STATUS.draft)) return "planner";
  if (set.has(KIT.spec) && set.has(KIT.protector)) return null;
  if (set.has(KIT.spec) && set.has(STATUS.draft)) return "scaffolder";
  return null;
}
