# agent.name = agency-tester
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "tester";
      description = "Agency tester: preview verify, request fixes, or deploy-approve.";
    })
  ];
  agent.compose = [
    layers.agent-browser
    layers.osmani-browser
    layers.devenv
    layers.hunt
    layers.impeccable
    layers.quickpage
  ];
}
