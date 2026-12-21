#!/usr/bin/env node
/**
 * The fleet's inventory: does every role's `latest` resolve at the route `rig`
 * pulls?
 *
 *   node --experimental-strip-types scripts/fleet-inventory.ts \
 *     [--host repo.slopkit.dev]
 *
 * One module owns the question, its three answers and the spelling both the
 * publish summary and the nightly default-branch line use. It reads every role
 * directory under `agents/`, asks `HEAD <host>/agents/agency-<role>/tags/latest`,
 * and never reads a timestamp: freshness is the read-back's job, presence is
 * this one's. A 2xx is `present`, a 404 is `missing`, and any other status, an
 * answer with no status, or a read that throws is `unreadable`. An unreadable
 * role is not a missing one — the publish run must not spend a repair publish
 * on a role the registry could not answer for.
 *
 * The registry read is injected for tests. The real read sends no credential of
 * any kind and takes its own fetch, never the GitLab API's authenticated one.
 *
 * Output: one machine line on stdout —
 *
 *   fleet-inventory fleet=11/11 missing= unreadable=
 *
 * and a diagnostic line on stderr for every role that is not present. The exit
 * status is 0 whenever the inventory ran; the caller decides from the result.
 */
import { errorMessage } from "../src/errors.ts";
import { cliFlags } from "../src/util/cli-args.ts";
import { imageUrl, workspaceRoles } from "./assert-publish-freshness.ts";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** The host the publish jobs write, and the default this reads. */
export const DEFAULT_HOST = "repo.slopkit.dev";

/** One registry probe; a registry that has not answered in this long has not answered. */
const PROBE_TIMEOUT_MS = 15_000;

export const USAGE = "usage: fleet-inventory.ts [--host HOST]";

/** What the registry said about one role's `latest`, or the error the read threw. */
export type RegistryAnswer = { status: number } | { error: string };
export type RegistryRead = (
  url: string,
) => Promise<RegistryAnswer | null | undefined>;

export type FleetOutcome = "present" | "missing" | "unreadable";

export type FleetReading = {
  role: string;
  outcome: FleetOutcome;
  /** Why the outcome was reached, in the words the diagnostic line uses. */
  detail: string;
};

export type FleetInventory = {
  host: string;
  roles: string[];
  readings: FleetReading[];
  present: string[];
  missing: string[];
  unreadable: string[];
};

/** The parts the shared `fleet=` spelling needs, in role order. */
export type FleetSummary = {
  total: number;
  present: string[];
  missing: string[];
  unreadable: string[];
};

/**
 * One answer as presence, absence or unreadable. The status is the whole
 * judgement: headers are never read, so a 2xx with no timestamp is present.
 */
export function classifyFleetAnswer(
  answer: RegistryAnswer | null | undefined,
): { outcome: FleetOutcome; detail: string } {
  if (answer == null) {
    return { outcome: "unreadable", detail: "the registry gave no answer" };
  }
  if ("error" in answer) {
    return { outcome: "unreadable", detail: `read failed: ${answer.error}` };
  }
  if (typeof answer.status !== "number") {
    return { outcome: "unreadable", detail: "the registry gave no status" };
  }
  if (answer.status >= 200 && answer.status < 300) {
    return { outcome: "present", detail: `the registry answered ${answer.status}` };
  }
  if (answer.status === 404) {
    return { outcome: "missing", detail: "the registry has no such tag" };
  }
  return {
    outcome: "unreadable",
    detail: `the registry answered ${answer.status}, so the tag could not be read`,
  };
}

/**
 * The real registry probe: a bare `HEAD` against the card address. No
 * `headers` are passed, so no GitLab token, job token or authorization reaches
 * a third-party registry.
 */
export function registryRead(fetchImpl: FetchImpl = fetch): RegistryRead {
  return async (url) => {
    try {
      const res = await fetchImpl(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      await res.body?.cancel();
      return { status: res.status };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  };
}

export type InventoryOptions = {
  host?: string;
  /** Defaults to every `agents/agency-<role>` directory in the tree. */
  roles?: string[];
  readRegistry: RegistryRead;
  /** Diagnostic lines for roles that are not present. */
  log?: (line: string) => void;
};

export async function readFleetInventory(
  opts: InventoryOptions,
): Promise<FleetInventory> {
  const host = opts.host ?? DEFAULT_HOST;
  const roles = [...(opts.roles ?? workspaceRoles())].sort();
  const readings: FleetReading[] = [];
  for (const role of roles) {
    const url = imageUrl(host, role, "latest");
    let answer: RegistryAnswer | null | undefined;
    try {
      answer = await opts.readRegistry(url);
    } catch (error) {
      answer = { error: errorMessage(error) };
    }
    const reading: FleetReading = { role, ...classifyFleetAnswer(answer) };
    readings.push(reading);
    if (reading.outcome !== "present") {
      const label = reading.outcome === "missing" ? "MISSING" : "UNREADABLE";
      opts.log?.(`fleet ${label} ${role}@latest ${reading.detail}`);
    }
  }
  return {
    host,
    roles,
    readings,
    present: readings.filter((r) => r.outcome === "present").map((r) => r.role),
    missing: readings.filter((r) => r.outcome === "missing").map((r) => r.role),
    unreadable: readings.filter((r) => r.outcome === "unreadable").map((r) => r.role),
  };
}

export function summarizeFleet(
  inventory: Pick<FleetInventory, "roles" | "present" | "missing" | "unreadable">,
): FleetSummary {
  return {
    total: inventory.roles.length,
    present: [...inventory.present],
    missing: [...inventory.missing],
    unreadable: [...inventory.unreadable],
  };
}

/**
 * The one `fleet=` spelling both callers print. Complete only when every role
 * answered present; missing roles keep the spec's `MISSING:a,b` form, and an
 * unreadable role uses `UNREADABLE:a,b`, joined with `;` when both kinds are
 * present. A list never reads as `total/total` unless every role is proven.
 */
export function fleetToken(summary: FleetSummary): string {
  if (summary.missing.length === 0 && summary.unreadable.length === 0) {
    return `fleet=${summary.present.length}/${summary.total}`;
  }
  const parts: string[] = [];
  if (summary.missing.length > 0) {
    parts.push(`MISSING:${summary.missing.join(",")}`);
  }
  if (summary.unreadable.length > 0) {
    parts.push(`UNREADABLE:${summary.unreadable.join(",")}`);
  }
  return `fleet=${parts.join(";")}`;
}

export type RunOptions = {
  args: string[];
  /** Injected registry read; the CLI's own fetch when absent. */
  readRegistry?: RegistryRead;
  fetchImpl?: FetchImpl;
  roles?: string[];
  log?: (line: string) => void;
  logError?: (line: string) => void;
};

export async function run({
  args,
  readRegistry,
  fetchImpl,
  roles,
  log = console.log,
  logError = console.error,
}: RunOptions): Promise<number> {
  let host = DEFAULT_HOST;
  for (const { flag, arg, value } of cliFlags(args)) {
    if (flag === "--host") {
      const v = value();
      if (!v) {
        logError("fleet-inventory: --host needs a registry host");
        logError(USAGE);
        return 2;
      }
      host = v;
    } else {
      logError(`fleet-inventory: unknown argument: ${arg}`);
      logError(USAGE);
      return 2;
    }
  }
  const inventory = await readFleetInventory({
    host,
    roles,
    readRegistry: readRegistry ?? registryRead(fetchImpl ?? fetch),
    log: logError,
  });
  const summary = summarizeFleet(inventory);
  log(
    `fleet-inventory ${fleetToken(summary)} missing=${summary.missing.join(",")} unreadable=${summary.unreadable.join(",")}`,
  );
  return 0;
}

if (import.meta.main) {
  process.exitCode = await run({ args: process.argv.slice(2) });
}
