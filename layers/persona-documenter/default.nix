# Barbara's job prompt plus pinned write-tech skills from slopkit/skills.
# Rig skill fetch is GitHub-only; GitLab skills are fetchgit + local `path`.
{ lib, pkgs, ... }:
let
  skillsSrc = pkgs.fetchgit {
    url = "https://gitlab.techtailors.net/slopkit/skills.git";
    rev = "71e3b13a41e4d8028d1958024f58164d2e8d804c";
    hash = "sha256-moHxm5tpSbbpehTJ8ONILwtNdTNwT+LbMuZoPVrKw9s=";
  };
  writeTech = name: {
    inherit name;
    path = skillsSrc + "/skills/${name}";
  };
in
{
  agent.layers.persona-documenter = {
    enable = lib.mkDefault false;
    description = "Barbara (documenter): inventory docs after merge, write or skip, one source-MR note.";
    depends = [ "agency" ];

    files."AGENTS.md" = {
      source = ./AGENTS.md;
      mergeable = true;
    };

    skills = [
      (writeTech "write-tech-core")
      (writeTech "write-tech-blog-post")
      (writeTech "write-tech-getting-started")
      (writeTech "write-tech-how-to")
      (writeTech "write-tech-reference")
      (writeTech "write-tech-readme")
      (writeTech "write-tech-pr-comment")
      (writeTech "write-tech-pr-description")
      (writeTech "write-tech-commit-message")
      (writeTech "write-tech-landing")
    ];
  };
}
