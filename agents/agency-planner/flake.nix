{
  description = "rig agent: agency-planner — deepen draft epic and task plans";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs =
    { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "planner";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
      };
      description = "Agency planner: deepen draft epic and task plans.";
    };
}
