# agent.name = agency-pile-reviewer
{ layers, ... }:
{
  imports = [
    (import ../pile-role.nix {
      role = "reviewer";
      description = "Agency's reviewer in a Pile Thread: judge the code and then the documentation.";
    })
  ];
  agent.compose = [
    layers.review-writing
    layers.osmani-security
    layers.impeccable
    layers.agent-browser
    layers.pile-stage-review
  ];
}
