{
  description = "rig agent: agency-scaffolder — size specs, split to epics or one tiny task";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "scaffolder";
      description = "Agency scaffolder: size specs, split to epics or one tiny task.";
    };
}
