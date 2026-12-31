{
  description = "rig agent: agency-planner — deepen draft epic and task plans";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    memory.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory";
    memory-services.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory-services";
    ask.url = "git+https://gitlab.techtailors.net/slopkit/smartass?ref=main&dir=rig/layers/ask";
  };

  outputs =
    { nixpkgs, kit, ... }@inputs:
    import ../role-outputs.nix {
      inherit nixpkgs kit inputs;
      role = "planner";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
      };
      description = "Agency planner: deepen draft epic and task plans.";
    };
}
