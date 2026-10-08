{
  description = "Agency layer: devenv (devenv CLI + Nix substituter config)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs, ... }: {
    layer = import ./default.nix;
  };
}
