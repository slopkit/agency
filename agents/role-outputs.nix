# Shared outputs for an Agency role flake.
# Callers keep `inputs` in their own flake.nix so Nix can parse them statically.
{ role, description, nixpkgs, kit }:
let
  systems = [ "x86_64-linux" "aarch64-linux" ];
  forAllSystems = nixpkgs.lib.genAttrs systems;
  layerModules = [
    kit.kitLayers.base
    kit.kitLayers.flue
    kit.kitLayers.git
    kit.kitLayers.unslop
    kit.kitLayers.agent-browser
    (import ../layers/agency/default.nix)
  ];
  agentModule = import ./role.nix { inherit role description; };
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
    stack = [ "flue" "git" "unslop" "agency" ]
      ++ (if role == "tester" then [ "agent-browser" ] else [ ]);
  };

  packages = forAllSystems (system:
    let pkgs = nixpkgs.legacyPackages.${system};
    in {
      default = materialize { inherit pkgs; };
      root = sessionRoot { inherit pkgs; };
    }
  );
}
