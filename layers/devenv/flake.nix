{
  description = "Agency layer: devenv (devenv CLI + Nix substituter config)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { ... }: {
    layer = import ./default.nix;
  };
}
