{
  description = "rig agent: agency-planner — deepen draft epic and task plans";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.3.0";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
      role = "planner";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
      };
      description = "Agency planner: deepen draft epic and task plans.";
    };
}
