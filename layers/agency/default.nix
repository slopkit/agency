# Agency layer — secrets, network, DeepSeek default, and @slopkit/agency.
# Lives in the Agency repo (not slopkit-rig). Role flakes import this module.
{ lib, pkgs, ... }:
let
  # Only files that installPhase / npm install read. A whole-repo cleanSource
  # made kit-layer-agency-root change on CI, docs, and relay commits.
  agencySrc = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ../../package.json
      ../../package-lock.json
      ../../.npmrc
      ../../flue.config.ts
      ../../db.ts
      ../../src
    ];
  };
  # Agency sources plus agency-only dependencies. Flue packages are peers
  # supplied by the flue layer and are intentionally omitted here.
  agencyNpm = pkgs.buildNpmPackage {
    pname = "slopkit-agency";
    version = "0.1.0";
    src = agencySrc;
    npmDepsHash = "sha256-osFKZDIesABYg8mOqDaO+DZqTZIXOkBDWGSmtEGBHvM=";
    nodejs = pkgs.nodejs_26;
    dontNpmBuild = true;
    npmInstallFlags = [ "--omit=dev" "--omit=peer" ];
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/node_modules/@slopkit/agency $out/bin
      cp -a package.json package-lock.json src flue.config.ts db.ts node_modules \
        $out/lib/node_modules/@slopkit/agency/
      runHook postInstall
    '';
  };
in
{
  agent.layers.agency = {
    enable = lib.mkDefault false;
    description = "Agency toolkit: GitLab host/token, Flue DB, model keys, @slopkit/agency. No MCP.";
    # @slopkit/agency imports `@flue/*` from the flue layer, and the flue harness
    # only emits its service contract when flue is in the stack.
    depends = [ "flue" "git" ];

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
