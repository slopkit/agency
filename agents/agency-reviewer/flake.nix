{
  description = "rig agent: agency-reviewer — request changes or approve";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "reviewer";
      description = "Agency reviewer: request changes or approve.";
      extraLayerModules = {
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
      };
    };
}
