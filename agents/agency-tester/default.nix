# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-tester"; };
{ ... }:
{
  imports = [
    (import ../role.nix {
      role = "tester";
      description = "Agency tester: preview verify, request fixes, or deploy-approve.";
    })
  ];
  agent.stack = [ "agent-browser" "osmani-browser" ];
  agent.layers.chromium.enable = true;
  agent.layers.agent-browser.enable = true;
  agent.layers.osmani-browser.enable = true;
}
