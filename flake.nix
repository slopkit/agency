{
  description = "@slopkit/agency — kit-relay deploy via slopkit/push";

  inputs = {
    push.url = "git+https://gitlab.techtailors.net/slopkit/push?ref=main";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    # Layers that live in their product's repository.
    hunt.url = "git+https://gitlab.techtailors.net/slopkit/hunt?ref=main&dir=rig/layers/hunt";
    memory.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory";
    memory-services.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory-services";
    ask.url = "git+https://gitlab.techtailors.net/slopkit/smartass?ref=main&dir=rig/layers/ask";
    protector.url = "git+https://gitlab.techtailors.net/slopkit/protector?ref=main";
    nixpkgs.follows = "kit/nixpkgs";
  };

  outputs =
    {
      self,
      push,
      kit,
      nixpkgs,
      protector,
      hunt,
      memory,
      memory-services,
      ask,
    }:
    let
      inherit (nixpkgs) lib;
      systems = [ "x86_64-linux" ];
      forAllSystems = lib.genAttrs systems;
      fetchedSkills = import ./layers/fetched-skills/default.nix;

      roles = {
        scaffolder = "Agency scaffolder: size specs, split to epics or one tiny task.";
        planner = "Agency planner: deepen draft epic and task plans.";
        developer = "Agency developer: implement on the plan MR.";
        reviewer = "Agency reviewer: request changes or approve.";
        tester = "Agency tester: preview verify, request fixes, or deploy-approve.";
        documenter = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
        steward = "Agency steward: daily review of agents, propose improved setups.";
        guardian = "Agency guardian: daily protector-backlog review.";
        janitor = "Agency janitor: quality survey, small refactors, planned structural work.";
        operator = "Agency operator: chat-driven multi-repo orchestrator.";
        indexer = "Agency indexer: keep each project's knowledge base true.";
        pile-planner = "Agency's planner in a Pile Thread: turn the request into a plan.";
        pile-developer = "Agency's developer in a Pile Thread: build the plan and clear the way to landing.";
        pile-reviewer = "Agency's reviewer in a Pile Thread: judge the code and then the documentation.";
        pile-tester = "Agency's tester in a Pile Thread: try the change as its users will.";
        pile-documenter = "Agency's documenter in a Pile Thread: keep the docs true.";
      };

      agentOut =
        role:
        (import (./agents + "/agency-${role}/flake.nix")).outputs {
          self = ./agents + "/agency-${role}";
          inherit
            nixpkgs
            kit
            protector
            hunt
            memory
            memory-services
            ask
            ;
        };

      layerModules = {
        inherit (kit.layers)
          base
          flue
          git
          unslop
          agent-browser
          gitlab
          opencode
          openrouter
          # What the images for Pile compose besides: they run without Flue and GitLab.
          deepseek
          pile
          shell
          ;
        node = import ./agents/agency-tester/hunt-node.nix {
          base = kit.layers.node;
        };
        chromium = import ./layers/chromium/default.nix;
        agency = import ./layers/agency/default.nix;
        inherit (fetchedSkills)
          superpowers
          osmani-browser
          osmani-security
          impeccable
          mattpocock-research
          ;
        persona-documenter = import ./layers/persona-documenter/default.nix;
        brave-search = import ./layers/brave-search/default.nix;
        operator-kit = import ./layers/operator-kit/default.nix;
        devenv = import ./layers/devenv/default.nix;
        protector = import ./layers/protector/default.nix { inherit protector; };
        hunt = hunt.layer;
        # The mem service and `ask` wired into Flue (`memory`), and the bare
        # services the operator composes (`memory-services`).
        memory = memory.layer;
        memory-services = memory-services.layer;
        # Questions about the products' docs (slopkit/smartass).
        ask = ask.layer;
        writing = import ./layers/writing/default.nix;
        quickpage = import ./layers/quickpage/default.nix;
        slopkit-feedback = import ./layers/slopkit-feedback/default.nix;
        review-writing = import ./layers/review-writing/default.nix;
        operator-skills = import ./layers/operator-skills/default.nix;
        pile-client = import ./layers/pile-client/default.nix;
        pile-roles = import ./layers/pile-roles/default.nix;
        rust-cache = import ./layers/rust-cache/default.nix;
      }
      // import ./layers/pile-stages/default.nix;

      # Workspace catalog for the Rust `rig publish` CLI, computed with the
      # engine's `eval` (same shape `rig.lib.workspace` produces). Without it
      # `rig publish` cannot build agent cards.
      catalogPkgs = nixpkgs.legacyPackages.x86_64-linux;
      catalogEng = kit.lib.forPkgs catalogPkgs;
      agentModules = lib.listToAttrs (
        map (role: {
          name = "agency-${role}";
          value = import (./agents + "/agency-${role}/default.nix");
        }) (lib.attrNames roles)
      );
      catalogLayers = lib.mapAttrs (
        name: _:
        catalogEng.eval {
          inherit layerModules name;
          mode = "layer";
        }
      ) layerModules;
      catalogAgents = lib.mapAttrs (
        _: mod:
        catalogEng.eval {
          inherit layerModules;
          agentModules = [ mod ];
          mode = "agent";
        }
      ) agentModules;
    in
    {
      lib.x86_64-linux = push.lib.x86_64-linux;
      inherit layerModules;
      layers = layerModules;
      rig = {
        inherit (catalogEng) inspect;
        catalog = {
          layers = catalogLayers;
          agents = catalogAgents;
        };
        layers = catalogLayers;
      };

      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          eng = kit.lib.forPkgs pkgs;
          rolePkgs = lib.concatMapAttrs (
            role: _:
            let
              a = agentOut role;
            in
            {
              "agents-agency-${role}" = a.packages.${system}.default;
              "agents-agency-${role}-root" = a.packages.${system}.root;
            }
          ) roles;

          # The layer names the kit flake provides. Every other name in
          # `layerModules` is defined or overridden here, and its root must be
          # computed from this module: `kit.packages.layers-<name>-root` is
          # built against the kit's own layer, so reusing it for an override
          # publishes the kit's layer in place of this one. Chromium is the case
          # that bit: the kit's root carries its slim, source-built browser, and
          # every publish compiled Chromium for an hour.
          kitLayerNames = [
            "base"
            "flue"
            "git"
            "unslop"
            "agent-browser"
            "gitlab"
            "opencode"
            "deepseek"
            "pile"
            "shell"
          ];
          reuseKitRoot =
            name: builtins.elem name kitLayerNames && kit.packages.${system} ? "layers-${name}-root";

          layerRoots = lib.mapAttrs' (name: _: {
            name = "layers-${name}-root";
            value =
              if reuseKitRoot name then
                kit.packages.${system}."layers-${name}-root"
              else
                eng.sessionRootLayer {
                  inherit layerModules name;
                };
          }) layerModules;
        in
        rolePkgs // layerRoots
      );

      checks = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          tester = self.packages.${system}.agents-agency-tester;
          developer = self.packages.${system}.agents-agency-developer;
          planner = self.packages.${system}.agents-agency-planner;
          scaffolder = self.packages.${system}.agents-agency-scaffolder;
          reviewer = self.packages.${system}.agents-agency-reviewer;
          documenter = self.packages.${system}.agents-agency-documenter;
          steward = self.packages.${system}.agents-agency-steward;
          guardian = self.packages.${system}.agents-agency-guardian;
          janitor = self.packages.${system}.agents-agency-janitor;
          indexer = self.packages.${system}.agents-agency-indexer;
          operator = self.packages.${system}.agents-agency-operator;
          developerRoot = self.packages.${system}.agents-agency-developer-root;
          stewardRoot = self.packages.${system}.agents-agency-steward-root;
        in
        {
          agency-fetched-skills =
            pkgs.runCommand "check-agency-fetched-skills"
              {
                inherit
                  developer
                  reviewer
                  planner
                  tester
                  steward
                  ;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                # Developer carries plan execution, security, design, review, and
                # browser skills; reviewer carries the security, design, review,
                # and browser set.
                for role in "$developer" "$reviewer"; do
                  for layer in osmani-security impeccable review-writing agent-browser; do
                    jq -e --arg l "$layer" '.compose | index($l)' "$role/compose.json" >/dev/null
                  done
                done
                jq -e '.compose | index("superpowers")' "$developer/compose.json" >/dev/null
                jq -e '.compose | index("osmani-security")' "$planner/compose.json" >/dev/null
                jq -e '.compose | index("osmani-browser") | not' "$developer/compose.json" >/dev/null
                jq -e '.compose | index("superpowers") | not' "$reviewer/compose.json" >/dev/null
                for skill in executing-plans requesting-code-review; do
                  [ -f "$developer/skills/$skill/SKILL.md" ]
                  [ -f "$developer/skills/$skill/skill-ref.json" ]
                  jq -e '.fetched == true and .repo == "obra/superpowers"' \
                    "$developer/skills/$skill/skill-ref.json" >/dev/null
                  test ! -e "$reviewer/skills/$skill/SKILL.md"
                done
                for role in "$developer" "$reviewer"; do
                  [ -f "$role/skills/security-and-hardening/SKILL.md" ]
                  [ -f "$role/skills/security-and-hardening/skill-ref.json" ]
                  jq -e '.repo == "addyosmani/agent-skills"' \
                    "$role/skills/security-and-hardening/skill-ref.json" >/dev/null
                done
                for role in "$developer" "$reviewer" "$tester"; do
                  [ -f "$role/skills/impeccable/SKILL.md" ]
                  [ -f "$role/skills/impeccable/skill-ref.json" ]
                  jq -e '.repo == "pbakaus/impeccable"' \
                    "$role/skills/impeccable/skill-ref.json" >/dev/null
                done
                # The security skill points at ../../references/security-checklist.md.
                # rig fetches only the skill directory, so the layer vendors the
                # checklist at that relative path.
                for role in "$developer" "$reviewer" "$planner"; do
                  grep -q 'Threat Modeling' "$role/references/security-checklist.md"
                done
                [ -f "$steward/skills/research/SKILL.md" ]
                jq -e '.repo == "mattpocock/skills"' \
                  "$steward/skills/research/skill-ref.json" >/dev/null
                grep -q 'executing-plans' "$developer/skills/executing-plans/SKILL.md"
                grep -q 'security-and-hardening' "$reviewer/skills/security-and-hardening/SKILL.md"
                touch "$out"
              '';
          agency-tester-agent-browser =
            pkgs.runCommand "check-agency-tester-agent-browser"
              {
                inherit
                  tester
                  developer
                  reviewer
                  planner
                  ;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                # Tester keeps the browser, and developer/reviewer gained it; the
                # planner still has neither.
                for role in "$tester" "$developer" "$reviewer"; do
                  jq -e '.compose | index("agent-browser")' "$role/compose.json" >/dev/null
                  jq -e '.compose | index("chromium")' "$role/compose.json" >/dev/null
                done
                jq -e '.compose | index("agent-browser") | not' "$planner/compose.json" >/dev/null
                jq -e '.compose | index("chromium") | not' "$planner/compose.json" >/dev/null
                jq -e '.compose | index("osmani-browser")' "$tester/compose.json" >/dev/null
                jq -e '.compose | index("osmani-browser") | not' "$developer/compose.json" >/dev/null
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
          agency-tester-hunt =
            pkgs.runCommand "check-agency-tester-hunt"
              {
                inherit tester developer;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                # The tester runs Hunt scenarios against the preview and adds new
                # ones to the MR. The CLI, the Step SDK secret, and the skill all
                # have to reach the image; the developer does not need them.
                jq -e '.compose | index("hunt")' "$tester/compose.json" >/dev/null
                jq -e '.compose | index("hunt") | not' "$developer/compose.json" >/dev/null
                [ -f "$tester/skills/hunt/SKILL.md" ]
                grep -q 'hunt explore' "$tester/skills/hunt/SKILL.md"
                grep -q 'HUNT_SDK' "$tester/secrets/hunt.secretspec.toml"
                test -x "$(jq -r .path "$tester/runtime.json")/hunt"
                touch "$out"
              '';
          agency-writing-skills =
            pkgs.runCommand "check-agency-writing-skills"
              {
                inherit
                  scaffolder
                  planner
                  developer
                  guardian
                  steward
                  documenter
                  reviewer
                  ;
              }
              ''
                set -euo pipefail
                # Every artifact-writing role mounts the same contract. The
                # acceptance/proof fragments are generated into each skill, so
                # check the first line inside each marker: an empty block means
                # the skills repo shipped an unrendered file.
                for agent in "$scaffolder" "$planner" "$developer" "$guardian" "$steward"; do
                  for skill in write-tech-core write-tech-spec write-tech-epic-plan write-tech-task-plan write-tech-pr-description; do
                    [ -f "$agent/skills/$skill/SKILL.md" ]
                  done
                done
                for skill in write-tech-epic-plan write-tech-task-plan write-tech-pr-description; do
                  f="$planner/skills/$skill/SKILL.md"
                  [ "$(grep -A 1 '<!-- fragment:acceptance_template -->' "$f" | sed -n 2p)" = "## Acceptance criteria" ]
                  [ "$(grep -A 1 '<!-- fragment:proof_template -->' "$f" | sed -n 2p)" = "## Proof" ]
                done
                for skill in write-tech-task-plan write-tech-epic-plan; do
                  if grep -q 'at most 3' "$planner/skills/$skill/SKILL.md"; then
                    echo "FAIL: fixed task cap resurfaced in $skill" >&2
                    exit 1
                  fi
                done
                [ -f "$documenter/skills/write-tech-changelog/SKILL.md" ]
                test ! -e "$documenter/skills/write-tech-landing/SKILL.md"
                test ! -e "$documenter/skills/write-tech-pr-description-docs/SKILL.md"
                test ! -e "$documenter/skills/write-tech-task-plan/SKILL.md"
                test ! -e "$reviewer/skills/write-tech-task-plan/SKILL.md"
                echo "ok: writing skills mounted and rendered" > "$out"
              '';
          agency-devenv-layers =
            pkgs.runCommand "check-agency-devenv-layers"
              {
                inherit
                  tester
                  developer
                  planner
                  scaffolder
                  reviewer
                  documenter
                  steward
                  guardian
                  janitor
                  indexer
                  ;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                # Developer, tester, and the janitor compose the layer. The
                # janitor runs the project's own checks before and after a
                # refactor, so it needs the same dev shell as the implementers.
                for role in "$developer" "$tester" "$janitor"; do
                  jq -e '.compose | index("devenv")' "$role/compose.json" >/dev/null
                done
                for role in "$planner" "$scaffolder" "$reviewer" "$documenter" "$steward" \
                  "$guardian" "$indexer"; do
                  jq -e '.compose | index("devenv") | not' "$role/compose.json" >/dev/null
                done
                # The layer's guidance reaches the materialized instructions, and
                # the Nix config + CLI are present in every image.
                for role in "$developer" "$tester" "$janitor"; do
                  grep -q 'devenv shell' "$role/AGENTS.md"
                  grep -q 'Do not hand-install' "$role/AGENTS.md"
                  [ -f "$role/.config/nix/nix.conf" ]
                  grep -q 'experimental-features = nix-command flakes' "$role/.config/nix/nix.conf"
                  grep -q 'cache.slopkit.dev/slopkit' "$role/.config/nix/nix.conf"
                  # No `nixbld` group in the sandbox, so the build-user default
                  # would break every `devenv` build. The empty setting disables it.
                  grep -q '^build-users-group =$' "$role/.config/nix/nix.conf"
                  ! grep -q 'local-overlay-store' "$role/.config/nix/nix.conf"
                  # Without a default provider, `devenv shell` fails in every
                  # project that uses secretspec.
                  grep -q '^provider = "env"$' "$role/.config/secretspec/config.toml"
                  test -x "$(jq -r .path "$role/runtime.json")/devenv"
                  # `devenv` shells out to `nix`; the runtime's PATH injection is
                  # optional, so the image must carry an engine of its own.
                  test -x "$(jq -r .path "$role/runtime.json")/nix"
                  # Adopting a dependency is part of the janitor's lane, so the
                  # session has to reach the registries an install uses.
                  for registry in registry.npmjs.org index.crates.io proxy.golang.org pypi.org; do
                    jq -e --arg r "$registry" \
                      '.networkAllow | map(.domain) | index($r)' "$role/sandbox.json" >/dev/null
                  done
                done
                touch "$out"
              '';
          agency-documenter-write-tech =
            pkgs.runCommand "check-agency-documenter-write-tech"
              {
                inherit documenter developer;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                jq -e '.compose | index("persona-documenter")' "$documenter/compose.json" >/dev/null
                jq -e '.compose | index("persona-documenter") | not' "$developer/compose.json" >/dev/null
                for skill in write-tech-core write-tech-how-to write-tech-reference \
                  write-tech-readme write-tech-changelog write-tech-commit-message; do
                  [ -f "$documenter/skills/$skill/SKILL.md" ]
                done
                # Pages this role no longer writes stay off its tree: every mounted
                # skill is context the model pays for on each turn.
                for skill in write-tech-blog-post write-tech-getting-started \
                  write-tech-pr-comment write-tech-pr-description-docs \
                  write-tech-landing; do
                  test ! -e "$documenter/skills/$skill/SKILL.md"
                done
                grep -q 'write-tech-core' "$documenter/skills/write-tech-core/SKILL.md"
                grep -q 'Documented-by: bot-documenter' "$documenter/AGENTS.md"
                grep -q 'kit:layer:persona-documenter' "$documenter/AGENTS.md"
                touch "$out"
              '';
          agency-review-writing =
            pkgs.runCommand "check-agency-review-writing"
              {
                inherit developer reviewer;
              }
              ''
                set -euo pipefail
                # Developer commits and reviewer comments get the same writing
                # contract, so a format change lands in both trees.
                for role in "$developer" "$reviewer"; do
                  for skill in write-tech-core write-tech-commit-message write-tech-pr-comment \
                    write-tech-pr-description; do
                    [ -f "$role/skills/$skill/SKILL.md" ]
                  done
                done
                touch "$out"
              '';
          agency-skill-links =
            pkgs.runCommand "check-agency-skill-links"
              {
                inherit
                  scaffolder
                  planner
                  developer
                  reviewer
                  tester
                  documenter
                  steward
                  guardian
                  janitor
                  indexer
                  ;
              }
              ''
                set -euo pipefail
                # A skill that says "Read [x](../x/SKILL.md) first" needs x in
                # the same image, or the read fails on every wake (the reviewer
                # had write-tech-pr-comment without write-tech-core).
                for role in "$scaffolder" "$planner" "$developer" "$reviewer" "$tester" \
                  "$documenter" "$steward" "$guardian" "$janitor" "$indexer"; do
                  for md in "$role"/skills/*/SKILL.md; do
                    for dep in $(grep -o '](\.\./[a-z0-9-]*/SKILL\.md)' "$md" | sed 's#^](\.\./##; s#/SKILL\.md)$##' | sort -u); do
                      if [ ! -f "$role/skills/$dep/SKILL.md" ]; then
                        echo "FAIL: $md links $dep, which $role does not mount" >&2
                        exit 1
                      fi
                    done
                  done
                done
                touch "$out"
              '';
          agency-operator-skills =
            pkgs.runCommand "check-agency-operator-skills"
              {
                inherit operator;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                for layer in operator-skills superpowers osmani-browser osmani-security \
                  impeccable mattpocock-research brave-search protector agent-browser; do
                  jq -e --arg l "$layer" '.compose | index($l)' "$operator/compose.json" >/dev/null
                done
                for skill in quality-bar implement write-tech-changelog impeccable \
                  research security-and-hardening core brave-search protector; do
                  [ -f "$operator/skills/$skill/SKILL.md" ]
                done
                grep -q 'Threat Modeling' "$operator/references/security-checklist.md"
                touch "$out"
              '';
          agency-steward-layers =
            pkgs.runCommand "check-agency-steward-layers"
              {
                inherit steward developer;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                jq -e '.compose | index("brave-search")' "$steward/compose.json" >/dev/null
                jq -e '.compose | index("gitlab")' "$steward/compose.json" >/dev/null
                jq -e '.compose | index("brave-search") | not' "$developer/compose.json" >/dev/null
                grep -q 'BRAVE_API_KEY' "$steward/secrets/brave-search.secretspec.toml"
                grep -q 'GITLAB_TOKEN' "$steward/secrets/agency.secretspec.toml"
                touch "$out"
              '';
          agency-guardian-layers =
            pkgs.runCommand "check-agency-guardian-layers"
              {
                inherit guardian developer;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                jq -e '.compose | index("protector")' "$guardian/compose.json" >/dev/null
                jq -e '.compose | index("protector") | not' "$developer/compose.json" >/dev/null
                [ -f "$guardian/skills/protector/SKILL.md" ]
                grep -q 'protector check' "$guardian/skills/protector/SKILL.md"
                touch "$out"
              '';
          agency-flue-env =
            pkgs.runCommand "check-agency-flue-env"
              {
                inherit developer tester;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                jq -e '.services.flue.command == ["flue-agent-server"]' "$developer/services.json" >/dev/null
                jq -e '.services.flue.env.FLUE_AGENT_MODULE | endswith("/src/agents/developer.ts")' \
                  "$developer/services.json" >/dev/null
                jq -e '.services.flue.env.FLUE_DB_MODULE | endswith("/db.ts")' \
                  "$developer/services.json" >/dev/null
                jq -e '.services.flue.env.FLUE_AGENT_MODULE | endswith("/src/agents/tester.ts")' \
                  "$tester/services.json" >/dev/null
                jq -e '.mode == "service"' "$developer/harness.json" >/dev/null
                # The default model is priced, so usage records carry cost.
                jq -e '.providers.deepseek.models["deepseek-v4-flash"].cost | .input == 0.15 and .peak.input == 0.3 and .peak.days == [1,2,3,4,5]' \
                  "$developer/harness.json" >/dev/null
                touch "$out"
              '';
          agency-memory-layer =
            pkgs.runCommand "check-agency-memory-layer"
              {
                inherit developer steward operator;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                # Every Flue role runs mem's memory layer next to Flue — the mem
                # service and `ask` — and Flue's env points at both; the session's
                # backend decides what they serve.
                for role in "$developer" "$steward"; do
                  jq -e '.compose | index("memory")' "$role/compose.json" >/dev/null
                  jq -e '.services.mem.command == ["mem-service"]' "$role/services.json" >/dev/null
                  jq -e '.services.mem.ready.tcp == "127.0.0.1:7341"' "$role/services.json" >/dev/null
                  jq -e '.services.mem.env.MEM_LISTEN == "127.0.0.1:7341"' "$role/services.json" >/dev/null
                  jq -e '.services.flue.env.MEM_MCP_URL == "http://127.0.0.1:7341/mcp"' "$role/services.json" >/dev/null
                  jq -e '.services["mem-ask"].command == ["mem-ask-service"]' "$role/services.json" >/dev/null
                  jq -e '.services.flue.env.MEM_ASK_MCP_URL == "http://127.0.0.1:7343/mcp"' "$role/services.json" >/dev/null
                  jq -e '.services.ask.command == ["ask-service"]' "$role/services.json" >/dev/null
                  jq -e '.services.ask.env.ASK_LISTEN == "127.0.0.1:7344"' "$role/services.json" >/dev/null
                  jq -e '.services.ask.env.SMARTASS_CORPORA | split(" ") | map(split("=")[0]) == ["mem", "pot", "rig"]' "$role/services.json" >/dev/null
                  jq -e '.services.flue.env.ASK_MCP_URL == "http://127.0.0.1:7344/mcp"' "$role/services.json" >/dev/null
                  jq -e '.services.flue.env.FLUE_RUN_COST_LIMIT_USD == "1"' "$role/services.json" >/dev/null
                  # The tool list follows the session's memory system (memoryLayerFromEnv).
                  jq -e '.services.flue.env | has("MEM_MCP_TOOLS") | not' "$role/services.json" >/dev/null
                  test -x "$(jq -r .path "$role/runtime.json")/mem-service"
                  test -x "$(jq -r .path "$role/runtime.json")/mem-ask-service"
                  test -x "$(jq -r .path "$role/runtime.json")/mem"
                done
                # The service commits as the role's bot and serves the role's scope.
                jq -e '.services.mem.env.MEM_ROLE == "developer"' "$developer/services.json" >/dev/null
                jq -e '.services.mem.env.GIT_AUTHOR_NAME == "bot-developer"' "$developer/services.json" >/dev/null
                jq -e '.services.mem.env.GIT_COMMITTER_EMAIL == "bot-developer@slopkit.dev"' "$developer/services.json" >/dev/null
                jq -e '.services.mem.env.MEM_ROLE == "steward"' "$steward/services.json" >/dev/null
                # `ask` names the asker to the memory-ask session.
                jq -e '.services["mem-ask"].env.MEM_ROLE == "developer"' "$developer/services.json" >/dev/null
                jq -e '.services.mem.env.MEM_HARNESS == "flue"' "$developer/services.json" >/dev/null
                # The operator runs OpenCode and no Flue: it composes the same
                # services without the Flue wiring, and its `memory-*` tools
                # call them at the URLs on OpenCode's env.
                jq -e '.compose | index("memory") | not' "$operator/compose.json" >/dev/null
                jq -e '.compose | index("memory-services")' "$operator/compose.json" >/dev/null
                jq -e '.services | has("flue") | not' "$operator/services.json" >/dev/null
                jq -e '.services.mem.command == ["mem-service"]' "$operator/services.json" >/dev/null
                jq -e '.services["mem-ask"].command == ["mem-ask-service"]' "$operator/services.json" >/dev/null
                jq -e '.services.mem.env.MEM_ROLE == "operator"' "$operator/services.json" >/dev/null
                jq -e '.services.mem.env.MEM_HARNESS == "opencode"' "$operator/services.json" >/dev/null
                jq -e '.services.mem.env.GIT_AUTHOR_NAME == "bot-operator"' "$operator/services.json" >/dev/null
                jq -e '.services["mem-ask"].env.MEM_ROLE == "operator"' "$operator/services.json" >/dev/null
                jq -e '.services.opencode.env.MEM_MCP_URL == "http://127.0.0.1:7341/mcp"' "$operator/services.json" >/dev/null
                jq -e '.services.opencode.env.MEM_ASK_MCP_URL == "http://127.0.0.1:7343/mcp"' "$operator/services.json" >/dev/null
                test -x "$(jq -r .path "$operator/runtime.json")/mem-service"
                test -x "$(jq -r .path "$operator/runtime.json")/mem-ask-service"
                touch "$out"
              '';
          # One check for both npmDepsHash pins. `buildNpmPackage` fails when
          # package-lock.json moved and the hash did not, but it fails inside a
          # ten-minute image build with no name attached; realizing the two
          # composing roots here makes it a named flake check instead. They are
          # separate pins (`layers/agency`, `layers/operator-kit`), so both
          # roots are built — one check, two hashes.
          agency-layer-npm =
            pkgs.runCommand "check-agency-layer-npm"
              {
                developer = self.packages.${system}.agents-agency-developer;
                operatorRoot = self.packages.${system}.agents-agency-operator-root;
              }
              ''
                set -euo pipefail
                test -d "$developer" || {
                  echo "FAIL: layers/agency npmDepsHash does not match package-lock.json (agents-agency-developer)" >&2
                  exit 1
                }
                echo "ok: layers/agency npmDepsHash matches package-lock.json"
                test -d "$operatorRoot" || {
                  echo "FAIL: layers/operator-kit npmDepsHash does not match package-lock.json (agents-agency-operator-root)" >&2
                  exit 1
                }
                echo "ok: layers/operator-kit npmDepsHash matches package-lock.json"
                touch "$out"
              '';
          # The operator runs OpenCode's ACP and no Flue. A shared-layer
          # regression that quietly re-adds Flue to the operator lane, or drops
          # the work service, should fail here rather than in a live session.
          agency-operator-opencode =
            pkgs.runCommand "check-agency-operator-opencode"
              {
                inherit operator;
                # `-root` is the session root the runtime boots; realizing it here
                # is what makes "operator root builds" a real CI guarantee rather
                # than an eval-only claim.
                operatorRoot = self.packages.${system}.agents-agency-operator-root;
                # Developer still composes Flue; the operator must not.
                developer = self.packages.${system}.agents-agency-developer;
                nativeBuildInputs = [ pkgs.jq ];
              }
              ''
                set -euo pipefail
                # Each assertion echoes on success so a failure names the check
                # that failed and the file it read, instead of just exit code 1.
                assert() {
                  local label="$1"; shift
                  if "$@"; then
                    echo "ok: $label"
                  else
                    echo "FAIL: $label" >&2
                    echo "  args: $*" >&2
                    exit 1
                  fi
                }

                # Operator composes OpenCode + its own toolkit; developer does not
                # gain OpenCode from a shared layer. `compose` is the resolved list
                # (dependencies included), so this also proves no `flue` sneaks in
                # through a transitive compose.
                assert "operator composes opencode" \
                  jq -e '.compose | index("opencode")' "$operator/compose.json"
                assert "operator composes operator-kit" \
                  jq -e '.compose | index("operator-kit")' "$operator/compose.json"
                assert "operator does not compose flue" \
                  jq -e '.compose | index("flue") | not' "$operator/compose.json"
                assert "operator does not compose agency" \
                  jq -e '.compose | index("agency") | not' "$operator/compose.json"
                assert "developer does not compose opencode" \
                  jq -e '.compose | index("opencode") | not' "$developer/compose.json"

                # No Flue service on the operator; OpenCode's ACP block is the work
                # service. `services.json` omits `work` when it is null, so assert
                # presence on opencode and absence of the whole flue entry.
                assert "operator has no flue service" \
                  jq -e '.services | has("flue") | not' "$operator/services.json"
                assert "operator opencode service is acp work" \
                  jq -e '.services.opencode.work.kind == "acp"' "$operator/services.json"
                assert "operator has exactly one work service" \
                  jq -e '[.services[] | select(.work)] | length == 1' "$operator/services.json"
                assert "operator harness is service mode" \
                  jq -e '.mode == "service"' "$operator/harness.json"

                # No Flue wiring on the operator. Assert against named artifacts
                # rather than a recursive tree grep — a future operator-kit doc
                # that merely mentions `FLUE_AGENT_MODULE` must not fail a correct
                # image. The service map already has no `flue` entry (asserted
                # above); here the secretspec's `extends` chain and the scope files.
                if grep -q 'secrets/flue\.secretspec\.toml' "$operator/secretspec.toml"; then
                  echo "FAIL: operator secretspec extends the flue layer" >&2
                  cat "$operator/secretspec.toml" >&2
                  exit 1
                fi
                echo "ok: operator secretspec extends no flue layer"
                # The per-layer scopes: no flue scope file, and no Flue secret in
                # the operator-kit scope (`FLUE_DATABASE_URL` lived in
                # `layers/agency`, which this lane replaces).
                assert "operator has no flue secret scope" \
                  test ! -e "$operator/secrets/flue.secretspec.toml"
                [ -f "$operator/secrets/operator-kit.secretspec.toml" ] || {
                  echo "FAIL: operator-kit secret scope missing" >&2
                  ls -la "$operator/secrets" >&2 || true
                  exit 1
                }
                if grep -qE "FLUE_DATABASE_URL|FLUE_MODEL" \
                  "$operator/secrets/operator-kit.secretspec.toml"; then
                  echo "FAIL: Flue secret in the operator-kit scope" >&2
                  exit 1
                fi
                echo "ok: operator-kit scope has no Flue secret"
                # Positive control: the developer lane keeps its Flue wiring, so a
                # shared-layer regression that strips Flue from everyone fails
                # here. `FLUE_AGENT_MODULE` lives in the materialized tree's
                # `services.json` (`$developer`), not in the session root
                # (`$developerRoot` is `bin`/`lib` symlinks and runtime files) —
                # assert on the artifact, as the operator assertions do.
                assert "developer services carry FLUE_AGENT_MODULE" \
                  grep -q FLUE_AGENT_MODULE "$developer/services.json"

                # Guard the shared layers: the developer lane keeps its Flue service.
                assert "developer keeps the flue service" \
                  jq -e '.services.flue.command == ["flue-agent-server"]' "$developer/services.json"
                assert "developer flue service resolves its agent module" \
                  jq -e '.services.flue.env.FLUE_AGENT_MODULE | endswith("/src/agents/developer.ts")' \
                  "$developer/services.json"

                # The operator's agency tools reach OpenCode through the layer's
                # `tools.*` sources. Assert they were collected into the
                # materialized tree and that the set is the operator ACL row (not
                # all eighteen, and none missing) — a wrong layer placement
                # silently yields an empty surface, which is the bug this task
                # exists to close. `.opencode/tools/` is home-relative, so it is
                # in the materialized package (`$operator`), not the FHS root.
                for adapter in mr-comment mr-set-status mr-open-draft mr-update-description \
                  mr-merge mr-ask-human mr-restart-job \
                  git-push-branch spec-split-to-plans session-transcripts \
                  session-transcript-window session-transcript-output \
                  session-stop session-subscribe session-unsubscribe \
                  web-search memory-read memory-write memory-grep memory-list \
                  memory-ask memory-projects; do
                  assert "operator OpenCode tool '$adapter' is materialized" \
                    test -f "$operator/.opencode/tools/$adapter.ts"
                done
                # Exactly the twenty-two declared adapters; the layer installs only
                # declared tools, so a stray file would mean a tool OpenCode is
                # not told about (the shared helper lives in the mirrored kit).
                assert "operator has no unlisted OpenCode tool" \
                  test "$(ls "$operator/.opencode/tools" | wc -l)" -eq 22
                # The layer installs the mirrored tool core beside the adapters as
                # `files`, so their `../kit/...` resolves. A missing member is the
                # "empty surface again" failure this task exists to close, so check
                # the core entry points, not just the directory.
                for kitfile in tools/core/gitlab-actions.ts tools/core/restart-job.ts tools/core/description.ts \
                  tools/core/set-status.ts \
                  tools/core/session-transcripts.ts tools/core/transcript-window.ts \
                  tools/core/session-stop.ts \
                  tools/core/subscriptions.ts tools/core/web-search.ts \
                  runtime/session.ts runtime/session-control.ts runtime/session-namespace.ts \
                  subscriptions/match.ts subscriptions/store.ts subscriptions/types.ts \
                  agent-ci/conversation-id.ts indexer/registry.ts indexer/slug.ts \
                  tools/step.ts tools/context.ts tools/opencode/shared.ts \
                  tools/metadata.ts errors.ts util/process.ts \
                  gitlab/labels.ts gitlab/client.ts gitlab/env.ts gitlab/http.ts \
                  memory/core.ts memory/mcp-call.ts memory/operator-layer.ts; do
                  assert "operator kit has $kitfile" \
                    test -f "$operator/.opencode/kit/$kitfile"
                done
                assert "operator kit carries pg for the transcripts body" \
                  test -d "$operator/node_modules/pg"
                # `session_stop`'s factory imports the package by name, so the
                # link (not just the install in the derivation) is what matters.
                assert "operator kit links the runtime client for session_stop" \
                  test -d "$operator/node_modules/@slopkit/runtime-client"
                # The bare specifiers are rewritten at install time; a leftover one
                # would fail at runtime in the session, not here.
                if grep -rqE '"@slopkit/agency/' "$operator/.opencode/tools"; then
                  echo "FAIL: an adapter kept a bare @slopkit/agency specifier" >&2
                  grep -rlE '"@slopkit/agency/' "$operator/.opencode/tools" >&2
                  exit 1
                fi
                assert "operator adapters import the mirrored kit" \
                  grep -q '"../kit/tools/core/gitlab-actions.ts"' \
                  "$operator/.opencode/tools/mr-comment.ts"
                # The adapters and the Flue-free core they reach must not drag
                # Flue into the OpenCode session. The kit is the real risk: it is
                # a copy of the repo source tree.
                if grep -rlE '"@flue/runtime' "$operator/.opencode/tools" \
                  "$operator/.opencode/kit" 2>/dev/null; then
                  echo "FAIL: an operator OpenCode tool imports @flue/runtime" >&2
                  exit 1
                fi
                echo "ok: operator OpenCode tools are Flue-free"
                touch "$out"
              '';
          # The tools an agent shell is told to use must resolve in every role
          # root: `scripts/wait-ci.sh` (glab/bash/grep), `memory_grep` (rg),
          # and the usual text tools. Losing one should fail here, not a live
          # session that then burns turns rediscovering the gap. Check both a
          # plain MR role and the steward, which composes `layers.gitlab`.
          agency-session-tools =
            pkgs.runCommand "check-agency-session-tools"
              {
                inherit developerRoot stewardRoot developer;
                nativeBuildInputs = [
                  pkgs.git
                  pkgs.jq
                ];
              }
              ''
                set -euo pipefail
                for root in "$developerRoot" "$stewardRoot"; do
                  for tool in sed awk diff rg glab gh ps pkill getent file tar; do
                    if [ ! -x "$root/bin/$tool" ]; then
                      echo "missing '$tool' in $root/bin" >&2
                      exit 1
                    fi
                  done
                done
                # A commit in the role's shell has the role's bot as its author.
                export GIT_CONFIG_SYSTEM="$(jq -r .services.flue.env.GIT_CONFIG_SYSTEM "$developer/services.json")"
                HOME=$PWD git var GIT_AUTHOR_IDENT | grep -q '^bot-developer <bot-developer@slopkit.dev>'
                touch "$out"
              '';
        }
      );
    };
}
