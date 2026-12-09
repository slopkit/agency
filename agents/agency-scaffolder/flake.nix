{
  description = "rig agent: agency-scaffolder — size specs, split to epics or one tiny task";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.3.0";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
      role = "scaffolder";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
      };
      description = "Agency scaffolder: size specs, split to epics or one tiny task.";
    };
}
