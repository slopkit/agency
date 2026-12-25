# Commit-message and review-comment writing for the roles that push and review.
#
# The pin is a local copy (`./skills.nix`), not a shared sibling import: rig
# publishes the layer as a self-contained flake archive, so every import must
# stay inside this directory.
{ pkgs, ... }:
let
  skills = import ./skills.nix { inherit pkgs; };
in
{
  description = "Commit-message and review-comment writing skills.";
  # `write-tech-core` is the base the other two link to ("Read write-tech-core
  # first"), and the reviewer checks MR descriptions against
  # `write-tech-pr-description`. Roles that also compose `writing` get the same
  # pinned copies twice; rig keeps one per name.
  skills = [
    (skills.skill "write-tech-core")
    (skills.skill "write-tech-commit-message")
    (skills.skill "write-tech-pr-comment")
    (skills.skill "write-tech-pr-description")
  ];
}
