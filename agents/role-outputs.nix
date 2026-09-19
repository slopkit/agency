# Shared outputs for an Agency role flake.
# Callers keep `inputs` in their own flake.nix so Nix can parse them statically.
# Role flakes pass extra layers via extraLayerModules / extraStack.
{ role
, description
, nixpkgs
, kit
, extraLayerModules ? [ ]
, extraStack ? [ ]
}:
let
  systems = [ "x86_64-linux" "aarch64-linux" ];
  forAllSystems = nixpkgs.lib.genAttrs systems;
  layerModules = [
    kit.kitLayers.base
    kit.kitLayers.flue
    kit.kitLayers.git
    kit.kitLayers.unslop
    (import ../layers/agency/default.nix)
  ] ++ extraLayerModules;
  agentModule = import ./agency-${role}/default.nix;
  materialize = { pkgs }:
    kit.lib.materializeAgent {
      inherit pkgs layerModules;
      inherit agentModule;
    };
  sessionRoot = { pkgs }:
    (kit.lib.forPkgs pkgs).sessionRootAgent {
      inherit layerModules agentModule;
    };
in
{
  kitAgent = {
    name = "agency-${role}";
    inherit description;
    avatar = (import ./avatars.nix).${role} or "";
    stack = [ "flue" "git" "unslop" "agency" ] ++ extraStack;
  };

  packages = forAllSystems (system:
    let pkgs = nixpkgs.legacyPackages.${system};
    in {
      default = materialize { inherit pkgs; };
      root = sessionRoot { inherit pkgs; };
    }
  );
}
