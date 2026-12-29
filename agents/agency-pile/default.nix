# agent.name = agency-pile
#
# One image for every role that works in Pile. There a role is an agent's name
# in Pile and the Stages it owns: Pile starts a session of its own for each, and
# the Stage's prompt names the skill. On GitLab a role is an image, because its
# image is what holds its token and its tools.
#
# It carries no GitLab token, no Flue and no memory of the GitLab roles. Git and
# the Thread's tools come from rig's `pile` layer, with a token for each Turn.
{ layers, ... }:
{
  agent = {
    name = "agency-pile";
    description = "Agency's roles in a Pile Thread: plan, build, review, test, docs, land.";
    compose = [
      layers.shell
      layers.pile
      layers.opencode
      layers.deepseek
      layers.unslop
      layers.devenv
      layers.writing
      layers.review-writing
      layers.osmani-security
      layers.osmani-browser
      layers.impeccable
      # Brings node and agent-browser.
      layers.hunt
      layers.pile-roles
    ];
  };
}
