{
  description = "rig agent: agency-reviewer — request changes or approve";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.3.0";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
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
