# Agency's roles in a Pile Thread. Pile dispatches, holds the state and checks
# every right itself, so this layer carries words only: the rules all roles
# share, and Agency's own skills without GitLab in them. The skill of each
# Stage is in `../pile-stages`.
#
# `./shared` is generated from `src/skills` by `scripts/sync-pile-skills.ts`:
# rig publishes a layer as a self-contained flake archive, so it cannot import
# them. `scripts/pile-roles.test.ts` fails when they drift.
{ lib, pkgs, ... }:
let
  under =
    dir:
    lib.mapAttrsToList (name: _: {
      inherit name;
      path = dir + "/${name}";
    }) (lib.filterAttrs (_: type: type == "directory") (builtins.readDir dir));
in
{
  description = "Agency's planner, developer, reviewer, tester and documenter as Stages of a Pile Workflow. No GitLab, no Flue.";
  # What the skills and any project's scripts call. Layers bring the rest.
  packages = [
    pkgs.curl
    pkgs.diffutils
    pkgs.gawk
    pkgs.gnused
    pkgs.jq
    pkgs.ripgrep
  ];
  skills = under ./shared;
  files."AGENTS.md" = {
    source = ./AGENTS.md;
    mergeable = true;
  };
}
