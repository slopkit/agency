{
  description = "rig agent: agency-pile — Agency's roles in a Pile Thread";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs =
    { nixpkgs, kit, ... }:
    let
      fetchedSkills = import ../../layers/fetched-skills/default.nix;
    in
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "pile";
      extraLayerModules = {
        inherit (kit.layers)
          agent-browser
          deepseek
          hunt
          opencode
          pile
          shell
          ;
        inherit (fetchedSkills) impeccable osmani-browser osmani-security;
        chromium = import ../../layers/chromium/default.nix;
        devenv = import ../../layers/devenv/default.nix;
        # One Node in the image, as in the tester's.
        node = import ../agency-tester/hunt-node.nix { base = kit.layers.node; };
        pile-roles = import ../../layers/pile-roles/default.nix;
        review-writing = import ../../layers/review-writing/default.nix;
        writing = import ../../layers/writing/default.nix;
      };
    };
}
