{
  description = "rig agent: agency-developer — implement on the plan MR";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs =
    { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "developer";
      description = "Agency developer: implement on the plan MR.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        agent-browser = kit.layers.agent-browser;
        openrouter = kit.layers.openrouter;
        chromium = import ../../layers/chromium/default.nix;
        writing = import ../../layers/writing/default.nix;
        review-writing = import ../../layers/review-writing/default.nix;
        devenv = import ../../layers/devenv/default.nix;
        superpowers = (import ../../layers/fetched-skills/default.nix).superpowers;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
        impeccable = (import ../../layers/fetched-skills/default.nix).impeccable;
      };
    };
}
