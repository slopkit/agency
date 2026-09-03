# Agency layer — secrets, network, DeepSeek default, and @slopkit/agency.
# Lives in the Agency repo (not slopkit-rig). Role flakes import this module.
{ lib, pkgs, ... }:
let
  agencySrc = lib.cleanSource ../..;
  agencyNpm = pkgs.stdenvNoCC.mkDerivation {
    pname = "slopkit-agency";
    version = "0.1.0";
    src = agencySrc;
    dontConfigure = true;
    dontBuild = true;
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/node_modules/@slopkit/agency
      cp -a package.json src flue.config.ts db.ts $out/lib/node_modules/@slopkit/agency/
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
