# agent.name = agency-pile-tester
{ layers, ... }:
{
  imports = [
    (import ../pile-role.nix {
      role = "tester";
      description = "Agency's tester in a Pile Thread: try the change as its users will.";
    })
  ];
  agent.compose = [
    layers.devenv
    layers.review-writing
    layers.osmani-browser
    layers.impeccable
    # Brings node and agent-browser.
    layers.hunt
    layers.pile-stage-test
  ];
}
