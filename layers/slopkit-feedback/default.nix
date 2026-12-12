# slopkit-feedback: tell SlopKit what got in the way, on Mob.
#
# Mob (community.slopkit.dev) is where SlopKit tools take feature requests.
# This layer gives a session the `slopkit-feedback` skill, the Mob API key it
# posts with, and egress to Mob. Nothing else.
#
# Opt-in per project. Every role composes the layer, but a session only gets
# `MOB_API_KEY` when its project is in the relay's `KIT_FEEDBACK_PROJECTS`
# (`feedbackCreateEnv`), and the Flue roles only mount the skill when the key
# is there (`useFeedbackSkill`). A project that has not opted in sees neither.
#
# The key is a Mob API key: a JWT whose `scope` claim names the Permissions it
# may use. Mint it on community.slopkit.dev/account/api-keys with
# suggestion.read, suggestion.create, comment.create and vote.create.
{ ... }:
{
  description = "slopkit-feedback: suggest improvements to SlopKit tools on Mob (community.slopkit.dev).";

  secrets = {
    MOB_API_KEY = {
      description = "Mob API key (Authorization: Bearer), set only for projects in KIT_FEEDBACK_PROJECTS";
      required = false;
      secret = true;
    };
    MOB_URL = {
      description = "Mob's origin";
      required = false;
      default = "https://community.slopkit.dev";
    };
  };

  sandbox = {
    network.allow = [
      { domain = "community.slopkit.dev"; }
    ];
  };

  skills = [
    {
      name = "slopkit-feedback";
      path = ./SKILL.md;
    }
  ];
}
