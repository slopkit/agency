# Barbara's job prompt plus pinned write-tech skills from slopkit/skills.
# Rig skill fetch is GitHub-only; GitLab skills are fetchgit + local `path`.
{ lib, pkgs, ... }:
let
  skillsSrc = pkgs.fetchgit {
    url = "https://gitlab.techtailors.net/slopkit/skills.git";
    rev = "314152dccea023cb88f82a118db7ddbd2590b95d";
    hash = "sha256-P7M3MBa7eFQ0H1V9HFx8n7fyoutQCUvskItl+yiDD8M=";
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
      (writeTech "write-tech-readme")
      (writeTech "write-tech-getting-started")
      (writeTech "write-tech-how-to")
      (writeTech "write-tech-reference")
      (writeTech "write-tech-pr-description")
      (writeTech "write-tech-commit-message")
    ];
  };
}
