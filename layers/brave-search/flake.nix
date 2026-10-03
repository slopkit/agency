{
  description = "Agency layer: brave-search (BRAVE_API_KEY + web_search skill)";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs, ... }: {
    layer = import ./default.nix;
  };
}
