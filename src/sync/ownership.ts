import type { KitFrontmatter } from "./frontmatter.ts";

/**
 * The one file that may own a merge request or issue mirror target.
 *
 * Push sync and the one-time plan backfill both ask this module who claims a
 * target, so the duplicate rule has a single reading and a target can never be
 * written by one caller while another treats it as uniquely owned.
 */
export type MirrorTargetKind = "mr" | "issue";

export type MirrorTarget = {
  kind: MirrorTargetKind;
  iid: number;
};

export type TargetClaim = {
  target: MirrorTarget;
  paths: string[];
};

export type MirrorClaimant = {
  path: string;
  frontmatter: KitFrontmatter;
};

export function targetKey(target: MirrorTarget): string {
  return `${target.kind}:${target.iid}`;
}

function targetsOf(claimant: MirrorClaimant): MirrorTarget[] {
  const targets: MirrorTarget[] = [];
  const mrIid = claimant.frontmatter.mr_iid;
  if (typeof mrIid === "number" && mrIid > 0) {
    targets.push({ kind: "mr", iid: mrIid });
  }
  const issueIid = claimant.frontmatter.gitlab_iid;
  if (typeof issueIid === "number" && issueIid > 0) {
    targets.push({ kind: "issue", iid: issueIid });
  }
  return targets;
}

/** Every target claimed in the tree, with every claimant path. */
export function claimsByTarget(
  claimants: readonly MirrorClaimant[],
): Map<string, TargetClaim> {
  const claims = new Map<string, TargetClaim>();
  for (const claimant of claimants) {
    for (const target of targetsOf(claimant)) {
      const key = targetKey(target);
      const existing = claims.get(key);
      if (existing) {
        existing.paths.push(claimant.path);
      } else {
        claims.set(key, { target, paths: [claimant.path] });
      }
    }
  }
  return claims;
}

/** Targets claimed by two or more mirror files in the tree. */
export function duplicateClaims(
  claimants: readonly MirrorClaimant[],
): TargetClaim[] {
  return [...claimsByTarget(claimants).values()]
    .filter((claim) => claim.paths.length > 1)
    .map((claim) => ({
      target: claim.target,
      paths: [...claim.paths].sort(),
    }))
    .sort((a, b) =>
      a.target.kind === b.target.kind
        ? a.target.iid - b.target.iid
        : a.target.kind.localeCompare(b.target.kind)
    );
}

/**
 * Other mirror files in the tree already claiming `target`, excluding `path`.
 *
 * The backfill calls this before linking a plan: adding a second `mr_iid` to a
 * target owned elsewhere would recreate the overwrite cycle the duplicate rule
 * silences.
 */
export function otherClaimants(
  claimants: readonly MirrorClaimant[],
  target: MirrorTarget,
  path: string,
): string[] {
  const claim = claimsByTarget(claimants).get(targetKey(target));
  return (claim?.paths ?? []).filter((claimant) => claimant !== path).sort();
}
