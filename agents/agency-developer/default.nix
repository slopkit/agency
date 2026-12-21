# agent.name = agency-developer
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "developer";
      description = "Agency developer: implement on the plan MR.";
    })
  ];
  agent.compose = [
    layers.devenv
    layers.superpowers
    layers.writing
    layers.review-writing
    layers.osmani-security
    layers.impeccable
    layers.agent-browser
    layers.quickpage
    # OPENROUTER_API_KEY and openrouter.ai egress, for demo runs on free models.
    layers.openrouter
  ];
}
