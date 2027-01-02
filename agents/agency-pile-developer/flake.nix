{
  description = "rig agent: agency-pile-developer — Agency's developer in a Pile Thread";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    hunt.url = "git+https://gitlab.techtailors.net/slopkit/hunt?ref=main&dir=rig/layers/hunt";
  };

  outputs =
    { nixpkgs, kit, ... }@inputs:
    import ../role-outputs.nix {
      inherit nixpkgs kit inputs;
      role = "pile-developer";
      extraLayerModules = import ../pile-layers.nix { inherit kit inputs; };
    };
}
