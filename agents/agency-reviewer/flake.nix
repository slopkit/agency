{
  description = "rig agent: agency-reviewer — request changes or approve";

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
      role = "reviewer";
      description = "Agency reviewer: request changes or approve.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        agent-browser = kit.layers.agent-browser;
        chromium = import ../../layers/chromium/default.nix;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
        review-writing = import ../../layers/review-writing/default.nix;
        impeccable = (import ../../layers/fetched-skills/default.nix).impeccable;
      };
    };
}
