# The operator's toolkit: every Agency-owned skill from `src/skills` plus the
# write-tech docs skills it needs to write across repositories.
#
# `./local` is a generated mirror of `src/skills` (see
# `scripts/sync-operator-skills.sh`). It is a local copy, not an import of
# `../../src/skills`: rig publishes the layer as a self-contained flake archive,
# so every import must stay inside this directory. `src/layers/operator-skills.test.ts`
# keeps the mirror byte-identical to the source.
#
# The pin is a local copy (`./skills.nix`), for the same reason.
{ lib, pkgs, ... }:
let
  skills = import ./skills.nix { inherit pkgs; };
  localSkills = lib.mapAttrsToList
    (name: _: {
      inherit name;
      path = ./local + "/${name}";
    })
    (lib.filterAttrs (_: type: type == "directory") (builtins.readDir ./local));
in
{
  description = "Operator skills: Agency-owned workflow skills plus write-tech docs skills.";
  skills = localSkills ++ [
    (skills.skill "write-tech-blog-post")
    (skills.skill "write-tech-getting-started")
    (skills.skill "write-tech-how-to")
    (skills.skill "write-tech-reference")
    (skills.skill "write-tech-readme")
    (skills.skill "write-tech-pr-comment")
    (skills.skill "write-tech-pr-description-docs")
    (skills.skill "write-tech-commit-message")
    (skills.skill "write-tech-landing")
    (skills.skill "write-tech-changelog")
  ];
}
