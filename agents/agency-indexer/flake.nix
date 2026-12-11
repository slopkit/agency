{
  description = "rig agent: agency-indexer — per-project knowledge base";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.4.1";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
      role = "indexer";
      description = "Agency indexer: keep each project's knowledge base true — code map, decisions, known issues.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
      };
    };
}
