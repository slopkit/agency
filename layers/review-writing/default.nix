# Commit-message and review-comment writing for the roles that push and review.
#
# The pin is a local copy (`./skills.nix`), not a shared sibling import: rig
# publishes the layer as a self-contained flake archive, so every import must
# stay inside this directory.
{ layers, pkgs, ... }:
let
  skills = import ./skills.nix { inherit pkgs; };
in
{
  description = "Commit-message and review-comment writing skills.";
  skills = [
    (skills.skill "write-tech-commit-message")
    (skills.skill "write-tech-pr-comment")
  ];
}
