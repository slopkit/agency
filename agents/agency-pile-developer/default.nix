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
    # A plan asks for the product's Hunt suite to pass before Review. Brings
    # node, bun and agent-browser.
    layers.hunt
    layers.pile-stage-build
  ];
}
