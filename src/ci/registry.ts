/**
 * The registry's tag-card addresses and the one bare HEAD probe both CI
 * helpers read them with.
 *
 * The publisher writes `name:tag` under `agents/agency-<role>/tags/<tag>` and
 * `layers/<name>/tags/<tag>`; `fleet-inventory` asks whether `latest` resolves
 * and `assert-publish-freshness` reads `last-modified` back. Address building,
 * the workspace role list and the probe budget live here once so the two
 * readers cannot drift, and neither helper imports the other.
 *
 * A probe sends no credential of any kind: no GitLab token, job token or
 * authorization reaches a third-party registry.
 */
import { readdirSync } from "node:fs";
import { errorMessage } from "../errors.ts";
import type { FetchImpl } from "../util/fetch.ts";

/** The host the publish jobs write, and the default the readers use. */
export const DEFAULT_HOST = "repo.slopkit.dev";

/** One registry probe; a registry that has not answered in this long has not answered. */
const PROBE_TIMEOUT_MS = 15_000;

/** One answer: what the registry said about a tag card, or the error the read threw. */
export type RegistryHead =
  | { status: number; lastModified: string | null }
  | { error: string };

/** `agents/agency-<role>`, i.e. every directory the publish loop walks. */
export function workspaceRoles(dir = "agents"): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("agency-"))
    .map((e) => e.name.slice("agency-".length))
    .sort();
}

/**
 * The registry's tag-card address, and the one place it is built.
 *
 * Both kinds keep a tag card at `name/tags/tag`, which is where the CLI has
 * written cards since slopkit/rig 0.5.1 (`cards under /tags/`). The 2026-12-06
 * probe that found an agent's `/tags/tag` absent ran before any agent publish
 * on that CLI had succeeded; the `name@tag` cards it did find are the 0.4.x
 * writes, frozen at 2026-11-29, and reading them calls every fresh agent tag
 * stale or absent. Neither is a publish ref: the publisher writes `name:tag`
 * since the CLI reserved `@` for a runner, so the write and read grammars live
 * apart on purpose.
 */
export function cardUrl(
  host: string,
  kind: "agents" | "layers",
  name: string,
  tag: string,
): string {
  const image = kind === "agents" ? `agency-${name}` : name;
  return `https://${host}/${kind}/${image}/tags/${tag}`;
}

export function imageUrl(host: string, role: string, tag: string): string {
  return cardUrl(host, "agents", role, tag);
}

/** A layer image, which the registry keys under `layers/` rather than `agents/`. */
export function layerImageUrl(host: string, layer: string, tag: string): string {
  return cardUrl(host, "layers", layer, tag);
}

/** One HEAD against a tag card, with its headers; no credential is sent. */
export async function readRegistryTag(
  fetchImpl: FetchImpl,
  url: string,
): Promise<RegistryHead> {
  try {
    const res = await fetchImpl(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const lastModified = res.headers.get("last-modified");
    await res.body?.cancel();
    return { status: res.status, lastModified };
  } catch (error) {
    return { error: errorMessage(error) };
  }
}
