# agent.name = agency-steward
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "steward";
      description = "Agency steward: daily agent review, propose kit::spec improvements.";
    })
  ];
  agent.compose = [ layers.brave-search layers.gitlab ];
}
