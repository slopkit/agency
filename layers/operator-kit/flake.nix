{
  description = "rig layer: operator-kit — operator secrets, model, and shell tools (no Flue)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs, ... }: {
    layer = import ./default.nix;
  };
}
