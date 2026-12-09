{
  description = "rig agent: agency-scaffolder — size specs, split to epics or one tiny task";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+file:///home/wito/Projects/mem?ref=refs/heads/wito/flat-wiki";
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
