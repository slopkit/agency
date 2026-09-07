# Agency layer — secrets, network, DeepSeek default, and @slopkit/agency.
# Lives in the Agency repo (not slopkit-rig). Role flakes import this module.
{ lib, pkgs, ... }:
let
  agencySrc = lib.cleanSource ../..;
  # Full npm tree so `flue` and `@slopkit/agency` resolve inside Rig sessions.
  # A source-only copy left harness.json unable to exec `flue`.
  agencyNpm = pkgs.buildNpmPackage {
    pname = "slopkit-agency";
    version = "0.1.0";
    src = agencySrc;
    npmDepsHash = "sha256-FZf1SOsOE8AmtrC11Ee08BIyKz/WbYJyVo6QSARM38E=";
    nodejs = pkgs.nodejs_26;
    dontNpmBuild = true;
    npmInstallFlags = [ "--omit=dev" ];
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/node_modules/@slopkit/agency $out/bin
      cp -a package.json package-lock.json src flue.config.ts db.ts node_modules \
        $out/lib/node_modules/@slopkit/agency/
      ln -sf $out/lib/node_modules/@slopkit/agency/node_modules/@flue/cli/bin/flue.mjs \
        $out/bin/flue
      # Flue skill virtual modules import @flue/runtime/internal via NODE_PATH.
      ln -sfn @slopkit/agency/node_modules/@flue $out/lib/node_modules/@flue
      runHook postInstall
    '';
  };
in
{
  agent.layers.agency = {
    enable = lib.mkDefault false;
    description = "Agency toolkit: GitLab host/token, Flue DB, model keys, @slopkit/agency. No MCP.";
    depends = [ "git" ];

    secretspec = ./secretspec.toml;

    packages = [ pkgs.nodejs_26 agencyNpm ];

    models = {
      default = "deepseek/deepseek-chat";
      providers.deepseek = {
        name = "DeepSeek";
        kind = "openai-compatible";
        baseURL = "https://api.deepseek.com/v1";
        apiKeyEnv = "DEEPSEEK_API_KEY";
        models = {
          deepseek-chat = { name = "DeepSeek Chat"; };
          deepseek-reasoner = { name = "DeepSeek Reasoner"; };
        };
      };
    };

    sandbox = {
      network.allow = [
        { domain = "gitlab.techtailors.net"; }
        { domain = "*.gitlab.techtailors.net"; }
        { domain = "api.deepseek.com"; }
        { domain = "*.deepseek.com"; }
        { domain = "api.openai.com"; }
        { domain = "api.anthropic.com"; }
      ];
      fs.writeAllow = [ "/workspace" "/home/agent" ];
    };

    files."AGENTS.md" = {
      source = ./AGENTS.md;
      mergeable = true;
    };
  };
}
