# Shared outputs for an Agency role flake.
# Callers keep `inputs` in their own flake.nix so Nix can parse them statically.
# Role flakes pass extra layers via extraLayerModules (attrset of modules).
{ role
, description
, nixpkgs
, kit
  # The slopkit/mem flake. Every role built from `role.nix` passes it; the
  # operator, which does not, gets no memory-flat-wiki layer.
, mem ? null
, extraLayerModules ? { }
}:
let
  systems = [ "x86_64-linux" "aarch64-linux" ];
  forAllSystems = nixpkgs.lib.genAttrs systems;
  layerModules = {
    base = kit.layers.base;
    flue = kit.layers.flue;
    git = kit.layers.git;
    unslop = kit.layers.unslop;
    agency = import ../layers/agency/default.nix;
    slopkit-feedback = import ../layers/slopkit-feedback/default.nix;
  } // nixpkgs.lib.optionalAttrs (mem != null) {
    memory-flat-wiki = import ../layers/memory-flat-wiki/default.nix { inherit mem; };
  } // extraLayerModules;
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
  agent = agentModule;

  packages = forAllSystems (system:
    let pkgs = nixpkgs.legacyPackages.${system};
    in {
      default = materialize { inherit pkgs; };
      root = sessionRoot { inherit pkgs; };
    }
  );
}
