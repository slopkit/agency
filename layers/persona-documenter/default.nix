# Barbara's job prompt plus pinned write-tech skills from slopkit/skills.
# The rev matches `layers/writing`; both layers carry the same local pin so
# each one archives as a self-contained flake.
{ layers, pkgs, ... }:
let
  skills = import ./skills.nix { inherit pkgs; };
in
{
  description = "Barbara (documenter): documentation inside the MR, skip by default, one short note.";
  compose = [ layers.agency ];

  files."AGENTS.md" = {
    source = ./AGENTS.md;
    mergeable = true;
  };

  # Only the pages this role writes. Landing pages, blog posts, release
  # descriptions, and review comments belong to other roles now, and every
  # mounted skill is context the model pays for on each turn.
  skills = [
    (skills.skill "write-tech-core")
    (skills.skill "write-tech-how-to")
    (skills.skill "write-tech-reference")
    (skills.skill "write-tech-readme")
    (skills.skill "write-tech-changelog")
    (skills.skill "write-tech-commit-message")
  ];
}
