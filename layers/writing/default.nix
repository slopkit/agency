# The writing contract every agent that produces an artifact mounts.
#
# Specs, epic plans, task plans, and merge-request descriptions share one
# source of truth: the `write-tech-*` skills in slopkit/skills. A role that
# mounts this layer writes artifacts to that contract instead of inventing a
# shape, and the acceptance/proof rules inside them are rendered from
# `fragments/`, so two skills cannot disagree.
{ layers, pkgs, ... }:
let
  skills = import ../slopkit-skills { inherit pkgs; };
in
{
  description = "Planning and MR-description skills: spec, epic plan, task plan, description.";
  skills = [
    (skills.skill "write-tech-core")
    (skills.skill "write-tech-spec")
    (skills.skill "write-tech-epic-plan")
    (skills.skill "write-tech-task-plan")
    (skills.skill "write-tech-pr-description")
  ];
}
