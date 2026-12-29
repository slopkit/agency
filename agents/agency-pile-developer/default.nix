# agent.name = agency-pile-developer
{ layers, ... }:
{
  imports = [
    (import ../pile-role.nix {
      role = "developer";
      description = "Agency's developer in a Pile Thread: build the plan and clear the way to landing.";
    })
  ];
  agent.compose = [
    layers.devenv
    layers.review-writing
    layers.osmani-security
    layers.impeccable
    layers.agent-browser
    layers.pile-stage-build
    layers.pile-stage-land
  ];
}
