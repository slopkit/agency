# agent.name = agency-indexer
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "indexer";
      description = "Agency indexer: keep each project's knowledge base true — code map, decisions, known issues.";
    })
  ];
  # The writing layer carries the write-tech skills a page or a note obeys. No
  # devenv layer: this role reads a checkout and a wiki, and never runs the
  # project's own build (the map job does that in the project's pipeline).
  agent.compose = [
    layers.writing
    layers.quickpage
  ];
}
