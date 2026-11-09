{
  description = "rig agent: agency-tester — preview verify, request fixes, or deploy-approve";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "tester";
      description = "Agency tester: preview verify, request fixes, or deploy-approve.";
      extraLayerModules = {
        inherit (kit.layers) chromium agent-browser;
        devenv = import ../../layers/devenv/default.nix;
        osmani-browser = (import ../../layers/fetched-skills/default.nix).osmani-browser;
        impeccable = (import ../../layers/fetched-skills/default.nix).impeccable;
      };
    };
}
