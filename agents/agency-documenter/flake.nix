{
  description = "rig agent: agency-documenter — inventory docs after merge";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.3.0";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
      role = "documenter";
      description = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        persona-documenter = import ../../layers/persona-documenter/default.nix;
      };
    };
}
