{
  description = "rig agent: agency-indexer — per-project knowledge base";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    memory.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory";
    memory-services.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory-services";
    ask.url = "git+https://gitlab.techtailors.net/slopkit/smartass?ref=main&dir=rig/layers/ask";
  };

  outputs =
    { nixpkgs, kit, ... }@inputs:
    import ../role-outputs.nix {
      inherit nixpkgs kit inputs;
      role = "indexer";
      description = "Agency indexer: keep each project's knowledge base true — code map, decisions, known issues.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
      };
    };
}
