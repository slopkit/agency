# Barbara's job prompt plus pinned write-tech skills from slopkit/skills.
# The rev is shared with `layers/writing` (see `layers/slopkit-skills`), so a
# skill change is one bump for every consumer.
{ layers, pkgs, ... }:
let
  skills = import ../slopkit-skills { inherit pkgs; };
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
    (skills.skill "write-tech-pr-description")
    (skills.skill "write-tech-pr-description-docs")
    (skills.skill "write-tech-commit-message")
    (skills.skill "write-tech-landing")
  ];
}
