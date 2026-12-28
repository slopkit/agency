#!/usr/bin/env node
/**
 * Create a GitHub organisation's (or account's) memory repo, `<owner>/agency-memory`.
 *
 *   npm run memory:init -- <owner> [--app <app-slug>]
 *
 * Agency's GitHub App can read and push the repo but not create it: that
 * would need the Administration permission on every installation. So this
 * runs with your own `gh` sign-in (`gh auth login`), and you need the right to
 * create repositories in `<owner>`. It:
 *
 * 1. creates the repo, private, with a README so `main` exists (skipped when
 *    it is there already);
 * 2. shares it with the App (`slopkit` unless `--app` says otherwise) when the
 *    installation covers selected repositories only. When `gh` cannot read
 *    the installation, it prints the settings page where you add it by hand.
 *
 * The relay checks for the repo every five minutes while it is missing
 * (`src/tenants/memory-repo.ts`), so sessions created after that have
 * memory. The agents seed the layout on their first write.
 */
import { errorMessage } from "../errors.ts";
import { GITHUB_MEMORY_REPO } from "../memory/backend.ts";
import { runProcess, type ProcessResult } from "../util/process.ts";

export type Gh = (args: string[]) => Promise<ProcessResult>;

export const DEFAULT_APP_SLUG = "slopkit";

const DESCRIPTION = "SlopKit Agency memory: what the agents learn about this organisation's projects.";

type Installation = { id: number; app_slug: string; repository_selection: "all" | "selected" };

export type MemoryInitResult = {
  repo: string;
  created: boolean;
  /** `all`/`added`/`listed`: the App can read it; `manual`: you must add it at `settingsUrl`. */
  access: "all" | "added" | "listed" | "manual";
  settingsUrl?: string;
};

function json<T>(out: ProcessResult): T | null {
  if (out.code !== 0) return null;
  try {
    return JSON.parse(out.stdout) as T;
  } catch {
    return null;
  }
}

function failure(what: string, out: ProcessResult): Error {
  return new Error(`${what}: ${(out.stderr || out.stdout).trim() || `gh exited ${out.code}`}`);
}

export async function memoryInit(opts: {
  owner: string;
  app?: string;
  gh: Gh;
  log?: (line: string) => void;
}): Promise<MemoryInitResult> {
  const { owner, gh } = opts;
  const app = opts.app ?? DEFAULT_APP_SLUG;
  const log = opts.log ?? console.log;
  const repo = `${owner}/${GITHUB_MEMORY_REPO}`;

  const auth = await gh(["auth", "status", "--active"]);
  if (auth.code !== 0) {
    throw failure("gh is not signed in; run `gh auth login` first", auth);
  }
  const account = json<{ type: string }>(await gh(["api", `users/${owner}`]));
  if (!account) throw new Error(`${owner} is not a GitHub account or organisation gh can see`);
  const org = account.type === "Organization";

  let created = false;
  if ((await gh(["api", `repos/${repo}`, "--silent"])).code === 0) {
    log(`${repo} already exists`);
  } else {
    const out = await gh([
      "repo",
      "create",
      repo,
      "--private",
      "--add-readme",
      "--description",
      DESCRIPTION,
    ]);
    if (out.code !== 0) throw failure(`could not create ${repo}`, out);
    created = true;
    log(`created ${repo}`);
  }

  const installations = org
    ? json<{ installations: Installation[] }>(
      await gh(["api", `orgs/${owner}/installations`]),
    )?.installations
    : json<{ installations: Installation[] }>(
      await gh(["api", "user/installations"]),
    )?.installations;
  const installation = installations?.find((i) => i.app_slug === app);
  const settingsUrl = org
    ? `https://github.com/organizations/${owner}/settings/installations${installation ? `/${installation.id}` : ""}`
    : `https://github.com/settings/installations${installation ? `/${installation.id}` : ""}`;
  const manual = (why: string): MemoryInitResult => {
    log(`${why}: add ${repo} to the ${app} App at ${settingsUrl}`);
    return { repo, created, access: "manual", settingsUrl };
  };

  if (!installation) {
    // Listing an org's installations needs the `admin:org` scope, which
    // `gh auth login` does not ask for. An App on every repository needs
    // nothing more; check the page.
    const hint = org && !installations
      ? ` (gh needs the admin:org scope to read it: \`gh auth refresh -s admin:org\`)`
      : "";
    return manual(
      `cannot read the ${app} App's installation on ${owner}${hint}. ` +
        `If it covers all repositories, nothing more is needed; otherwise`,
    );
  }
  if (installation.repository_selection === "all") {
    log(`the ${app} App covers every repository in ${owner}`);
    return { repo, created, access: "all" };
  }
  const repoId = json<{ id: number }>(await gh(["api", `repos/${repo}`]))?.id;
  if (!repoId) return manual(`cannot read ${repo}'s id`);
  const listed = await gh([
    "api",
    `user/installations/${installation.id}/repositories`,
    "--paginate",
    "--jq",
    ".repositories[].id",
  ]);
  if (listed.code === 0 && listed.stdout.split(/\s+/).includes(String(repoId))) {
    log(`the ${app} App already has ${repo}`);
    return { repo, created, access: "listed" };
  }
  const added = await gh([
    "api",
    "--method",
    "PUT",
    `user/installations/${installation.id}/repositories/${repoId}`,
    "--silent",
  ]);
  if (added.code !== 0) return manual(`could not share ${repo} with the ${app} App`);
  log(`shared ${repo} with the ${app} App`);
  return { repo, created, access: "added" };
}

const USAGE = "usage: npm run memory:init -- <owner> [--app <app-slug>]";

export function parseArgs(argv: string[]): { owner: string; app?: string } | null {
  let owner = "";
  let app: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--app") {
      app = argv[++i];
      if (!app) return null;
    } else if (arg.startsWith("-")) {
      return null;
    } else if (!owner) {
      owner = arg;
    } else {
      return null;
    }
  }
  return owner ? { owner, ...(app ? { app } : {}) } : null;
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error(USAGE);
    process.exit(2);
  }
  const gh: Gh = (a) => runProcess("gh", a, process.cwd());
  try {
    const result = await memoryInit({ ...args, gh });
    console.log(
      result.access === "manual"
        ? `Memory is ready once ${result.repo} is shared with the App.`
        : `Memory is on for ${args.owner}: new agent sessions get it within five minutes.`,
    );
  } catch (err) {
    console.error(`memory:init: ${errorMessage(err)}`);
    process.exit(1);
  }
}
