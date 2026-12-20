{
  description = "rig layer: operator-kit — operator secrets, model, and shell tools (no Flue)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { ... }: {
    layer = import ./default.nix;
  };
}
