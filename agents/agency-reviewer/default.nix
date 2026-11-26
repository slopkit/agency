# agent.name = agency-reviewer
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "reviewer";
      description = "Agency reviewer: request changes or approve.";
    })
  ];
  agent.compose = [
    layers.osmani-security
    layers.review-writing
    layers.impeccable
    layers.agent-browser
    layers.quickpage
  ];
}
