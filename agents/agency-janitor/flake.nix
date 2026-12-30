{
  description = "rig agent: agency-janitor — quality survey, structural refactors, and planned improvements";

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
      role = "janitor";
      description = "Agency janitor: survey quality, ship structural refactors, plan larger ones.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        review-writing = import ../../layers/review-writing/default.nix;
        devenv = import ../../layers/devenv/default.nix;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
      };
    };
}
