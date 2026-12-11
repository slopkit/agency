{
  description = "rig agent: agency-steward — daily agent review";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.4.1";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
      role = "steward";
      description = "Agency steward: daily agent review, propose kit::spec improvements.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        brave-search = import ../../layers/brave-search/default.nix;
        mattpocock-research = (import ../../layers/fetched-skills/default.nix).mattpocock-research;
        gitlab = kit.layers.gitlab;
      };
    };
}
