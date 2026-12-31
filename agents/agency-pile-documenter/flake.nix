{
  description = "rig agent: agency-pile-documenter — Agency's documenter in a Pile Thread";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs =
    { nixpkgs, kit, ... }@inputs:
    import ../role-outputs.nix {
      inherit nixpkgs kit inputs;
      role = "pile-documenter";
      extraLayerModules = import ../pile-layers.nix { inherit kit inputs; };
    };
}
