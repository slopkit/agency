{
  description = "rig agent: agency-pile-tester — Agency's tester in a Pile Thread";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs =
    { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "pile-tester";
      extraLayerModules = import ../pile-layers.nix { inherit kit; };
    };
}
