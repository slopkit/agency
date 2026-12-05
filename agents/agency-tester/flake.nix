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
        quickpage = import ../../layers/quickpage/default.nix;
        agent-browser = kit.layers.agent-browser;
        chromium = import ../../layers/chromium/default.nix;
        devenv = import ../../layers/devenv/default.nix;
        osmani-browser = (import ../../layers/fetched-skills/default.nix).osmani-browser;
        impeccable = (import ../../layers/fetched-skills/default.nix).impeccable;
        # Hunt composes the kit's node layer and agent-browser (above).
        node = kit.layers.node;
        hunt = kit.layers.hunt;
      };
    };
}
