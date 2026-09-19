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

      fetchedSkills = (import ./layers/fetched-skills/flake.nix).outputs {
        self = ./layers/fetched-skills;
      };

      personaDocumenter = (import ./layers/persona-documenter/flake.nix).outputs {
        self = ./layers/persona-documenter;
      };

      roles = {
        scaffolder = "Agency scaffolder: size specs, split to epics or one tiny task.";
        planner = "Agency planner: deepen draft epic and task plans.";
        developer = "Agency developer: implement on the plan MR.";
        reviewer = "Agency reviewer: request changes or approve.";
        tester = "Agency tester: preview verify, request fixes, or deploy-approve.";
        documenter = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
      };

      agentOut = role: (import (./agents + "/agency-${role}/flake.nix")).outputs {
        self = ./agents + "/agency-${role}";
        inherit nixpkgs kit;
      };

      kitLayers = {
        inherit (kit.kitLayers) base flue git unslop chromium agent-browser;
        inherit (agencyLayer.kitLayers) agency;
        inherit (fetchedSkills.kitLayers) superpowers osmani-browser osmani-security;
        inherit (personaDocumenter.kitLayers) persona-documenter;
      };

      kitLayerMeta = {
        inherit (kit.kitLayerMeta) base flue git unslop chromium agent-browser;
        inherit (agencyLayer.kitLayerMeta) agency;
        inherit (fetchedSkills.kitLayerMeta) superpowers osmani-browser osmani-security;
        inherit (personaDocumenter.kitLayerMeta) persona-documenter;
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
                  (import (./agents + "/agency-${role}/default.nix"))
                ];
                mode = "agent";
              };
            in
            {
              inherit (ev) name description stackDeclared stack skills harnesses;
              avatar = ev.avatar or "";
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
          reviewer = self.packages.${system}.agents-agency-reviewer;
          documenter = self.packages.${system}.agents-agency-documenter;
        in
        {
          agency-fetched-skills = pkgs.runCommand "check-agency-fetched-skills"
            {
              inherit developer reviewer;
              nativeBuildInputs = [ pkgs.jq ];
            }
            ''
              set -euo pipefail
              jq -e '.stack | index("superpowers")' "$developer/stack.json" >/dev/null
              jq -e '.stack | index("osmani-security")' "$reviewer/stack.json" >/dev/null
              jq -e '.stack | index("osmani-browser") | not' "$developer/stack.json" >/dev/null
              jq -e '.stack | index("superpowers") | not' "$reviewer/stack.json" >/dev/null
              for skill in executing-plans requesting-code-review; do
                [ -f "$developer/skills/$skill/SKILL.md" ]
                [ -f "$developer/skills/$skill/skill-ref.json" ]
                jq -e '.fetched == true and .repo == "obra/superpowers"' \
                  "$developer/skills/$skill/skill-ref.json" >/dev/null
                test ! -e "$reviewer/skills/$skill/SKILL.md"
              done
              [ -f "$reviewer/skills/security-and-hardening/SKILL.md" ]
              [ -f "$reviewer/skills/security-and-hardening/skill-ref.json" ]
              jq -e '.repo == "addyosmani/agent-skills"' \
                "$reviewer/skills/security-and-hardening/skill-ref.json" >/dev/null
              test ! -e "$developer/skills/security-and-hardening/SKILL.md"
              grep -q 'executing-plans' "$developer/skills/executing-plans/SKILL.md"
              grep -q 'security-and-hardening' "$reviewer/skills/security-and-hardening/SKILL.md"
              touch "$out"
            '';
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
              jq -e '.stack | index("osmani-browser")' "$tester/stack.json" >/dev/null
              jq -e '.stack | index("osmani-browser") | not' "$developer/stack.json" >/dev/null
              [ -f "$tester/skills/browser-testing-with-devtools/SKILL.md" ]
              [ -f "$tester/skills/browser-testing-with-devtools/skill-ref.json" ]
              jq -e '.repo == "addyosmani/agent-skills"' \
                "$tester/skills/browser-testing-with-devtools/skill-ref.json" >/dev/null
              grep -q 'Chrome DevTools' "$tester/skills/browser-testing-with-devtools/SKILL.md"
              test ! -e "$developer/skills/browser-testing-with-devtools/SKILL.md"
              test ! -e "$tester/skills/agent-browser/SKILL.md"
              for skill in core dogfood; do
                [ -f "$tester/skills/$skill/SKILL.md" ]
                ! grep -q 'discovery stub' "$tester/skills/$skill/SKILL.md"
                grep -q 'agent-browser' "$tester/skills/$skill/SKILL.md"
              done
              grep -q 'AGENT_BROWSER_ALLOWED_DOMAINS' \
                "$tester/secrets/agent-browser.secretspec.toml"
              grep -q 'GITLAB_TOKEN' "$tester/secrets/agency.secretspec.toml"
              grep -q 'FLUE_DATABASE_URL' "$tester/secrets/agency.secretspec.toml"
              test -x "$(jq -r .path "$tester/runtime.json")/agent-browser"
              test -x "$(jq -r .path "$tester/runtime.json")/chromium"
              touch "$out"
            '';
          agency-documenter-write-tech = pkgs.runCommand "check-agency-documenter-write-tech"
            {
              inherit documenter developer;
              nativeBuildInputs = [ pkgs.jq ];
            }
            ''
              set -euo pipefail
              jq -e '.stack | index("persona-documenter")' "$documenter/stack.json" >/dev/null
              jq -e '.stack | index("persona-documenter") | not' "$developer/stack.json" >/dev/null
              for skill in write-tech-core write-tech-blog-post write-tech-getting-started \
                write-tech-how-to write-tech-reference write-tech-readme \
                write-tech-pr-comment write-tech-pr-description \
                write-tech-commit-message write-tech-landing; do
                [ -f "$documenter/skills/$skill/SKILL.md" ]
                test ! -e "$developer/skills/$skill/SKILL.md"
              done
              grep -q 'write-tech-core' "$documenter/skills/write-tech-core/SKILL.md"
              grep -q 'write-tech-landing' "$documenter/skills/write-tech-landing/SKILL.md"
              grep -q 'kit:layer:persona-documenter' "$documenter/AGENTS.md"
              touch "$out"
            '';
        }
      );
    };
}
