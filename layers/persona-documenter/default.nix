# Barbara's job prompt plus pinned write-tech skills from slopkit/skills.
# The rev matches `layers/writing`; both layers carry the same local pin so
# each one archives as a self-contained flake.
{ layers, pkgs, ... }:
let
  skills = import ./skills.nix { inherit pkgs; };
in
{
  description = "Barbara (documenter): inventory docs after merge, write or skip, one source-MR note.";
  compose = [ layers.agency ];

  files."AGENTS.md" = {
    source = ./AGENTS.md;
    mergeable = true;
  };

  skills = [
    (skills.skill "write-tech-core")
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
