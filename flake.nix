{
  description = "@slopkit/agency — kit-relay deploy via slopkit/push";

  inputs = {
    push.url = "git+https://gitlab.techtailors.net/slopkit/push?ref=main";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    nixpkgs.follows = "kit/nixpkgs";
  };

  outputs =
    { self
    , push
    , kit
    , nixpkgs
    }:
    let
      systems = [ "x86_64-linux" ];
      forAllSystems = nixpkgs.lib.genAttrs systems;

      agencyLayer = (import ./layers/agency/flake.nix).outputs {
        self = ./layers/agency;
      };

      roles = {
        scaffolder = "Agency scaffolder: size specs, split to epics or one tiny task.";
        planner = "Agency planner: deepen draft epic and task plans.";
        developer = "Agency developer: implement on the plan MR.";
        reviewer = "Agency reviewer: request changes or approve.";
        tester = "Agency tester: preview verify, request fixes, or deploy-approve.";
      };

      agentOut = role: (import (./agents + "/${role}/flake.nix")).outputs {
        self = ./agents + "/${role}";
        inherit nixpkgs kit;
      };

      kitLayers = {
        inherit (kit.kitLayers) base flue git unslop chromium agent-browser;
        inherit (agencyLayer.kitLayers) agency;
      };

      kitLayerMeta = {
        inherit (kit.kitLayerMeta) base flue git unslop chromium agent-browser;
        inherit (agencyLayer.kitLayerMeta) agency;
      };

      kitCatalogFor = system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          eng = kit.lib.forPkgs pkgs;
          allLayerModules = builtins.attrValues kitLayers;
          layers = eng.evalKit {
            layerModules = allLayerModules;
            mode = "layers";
          };
          evalRole = role: _desc:
            let
              ev = eng.evalKit {
                layerModules = allLayerModules;
                agentModules = [
                  (import (./agents + "/${role}/default.nix"))
                ];
                mode = "agent";
              };
            in
            {
              inherit (ev) name description stackDeclared stack skills harnesses;
            };
        in
        {
          inherit layers;
          agents = nixpkgs.lib.mapAttrs evalRole roles;
        };
    in
    {
      lib.x86_64-linux = push.lib.x86_64-linux;
      inherit kitLayers kitLayerMeta;
      kitCatalog = kitCatalogFor "x86_64-linux";
      kitAgents = nixpkgs.lib.mapAttrs (role: desc: (agentOut role).kitAgent) roles;

      packages = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          eng = kit.lib.forPkgs pkgs;
          rolePkgs = nixpkgs.lib.concatMapAttrs
            (role: _:
              let a = agentOut role;
              in {
                "agents-agency-${role}" = a.packages.${system}.default;
                "agents-agency-${role}-root" = a.packages.${system}.root;
              }
            )
            roles;
          layerRoots = nixpkgs.lib.mapAttrs'
            (name: mod: {
              name = "layers-${name}-root";
              value =
                if builtins.hasAttr "layers-${name}-root" kit.packages.${system}
                then kit.packages.${system}."layers-${name}-root"
                else eng.sessionRootLayer {
                  layerModules = [ mod ];
                  inherit name;
                };
            })
            kitLayers;
        in
        rolePkgs // layerRoots
      );

      checks = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          tester = self.packages.${system}.agents-agency-tester;
          developer = self.packages.${system}.agents-agency-developer;
        in
        {
          agency-tester-agent-browser = pkgs.runCommand "check-agency-tester-agent-browser"
            {
              inherit tester developer;
              nativeBuildInputs = [ pkgs.jq ];
            }
            ''
              set -euo pipefail
              jq -e '.stack | index("agent-browser")' "$tester/stack.json" >/dev/null
              jq -e '.stack | index("chromium")' "$tester/stack.json" >/dev/null
              jq -e '.stack | index("agent-browser") | not' "$developer/stack.json" >/dev/null
              jq -e '.stack | index("chromium") | not' "$developer/stack.json" >/dev/null
              test ! -e "$tester/skills/agent-browser/SKILL.md"
              for skill in core dogfood; do
                [ -f "$tester/skills/$skill/SKILL.md" ]
                ! grep -q 'discovery stub' "$tester/skills/$skill/SKILL.md"
                grep -q 'agent-browser' "$tester/skills/$skill/SKILL.md"
              done
              grep -q 'AGENT_BROWSER_ALLOWED_DOMAINS' \
                "$tester/secrets/agent-browser.secretspec.toml"
              test -x "$(jq -r .path "$tester/runtime.json")/agent-browser"
              test -x "$(jq -r .path "$tester/runtime.json")/chromium"
              touch "$out"
            '';
        }
      );
    };
}
