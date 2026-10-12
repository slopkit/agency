# Operator toolkit — `layers/agency` with the Flue parts removed.
#
# The operator's work service is OpenCode, not Flue: it composes no `flue` layer,
# runs no `flue-agent-server`, and needs no `@flue/*`. `layers/agency` cannot be
# reused as-is because it composes `flue`, injects `services.flue.env.FLUE_DB_MODULE`,
# and installs `@slopkit/agency`, whose tools all `import { defineTool } from
# "@flue/runtime"` and whose `nodejs` comes from the flue layer.
#
# There is no way to compose a layer for its packages while dropping its services:
# `mergeService` overrides fields, and a null-command service throws. So the
# operator gets its own layer. Do not edit `layers/agency`; the eight MR roles keep Flue.
{ lib, layers, pkgs, ... }:
{
  description = "Operator toolkit: GitLab host/token, DeepSeek model, shell tools. No Flue, no MCP.";
  compose = [ layers.git ];

  secrets = {
    GITLAB_TOKEN = {
      description = "GitLab PAT for the operator (KIT_TOKEN_OPERATOR)";
      required = true;
      secret = true;
    };
    GITLAB_WEBHOOK_TOKEN = {
      description = "GitLab webhook secret token (shared with the kit-relay trigger POST)";
      required = true;
      secret = true;
    };
    DEEPSEEK_API_KEY = {
      description = "Default model provider API key (deepseek)";
      required = true;
      secret = true;
    };
    GITLAB_HOST = {
      description = "GitLab host";
      required = false;
      default = "gitlab.techtailors.net";
    };
    KIT_MEMORY_GROUP = {
      description = "Group path for the kit-memory wiki";
      required = false;
      default = "slopkit";
    };
    OPENAI_API_KEY = {
      description = "OpenAI API key when the operator's model uses openai/";
      required = false;
      secret = true;
    };
    ANTHROPIC_API_KEY = {
      description = "Anthropic API key when the operator's model uses anthropic/";
      required = false;
      secret = true;
    };
  };

  # `scripts/wait-ci.sh` needs `glab` and `grep`; `sed`/`awk`/`diff` are table
  # stakes for a shell an agent is told to work in, and `rg` backs memory_search.
  # `glab` stays here rather than via `layers.gitlab` so only the operator and the
  # steward compose that layer. OpenCode itself comes from the `opencode` layer.
  packages = [
    pkgs.nodejs_26
    pkgs.gnused
    pkgs.gawk
    pkgs.diffutils
    pkgs.ripgrep
    pkgs.glab
  ];

  # `layers/opencode` generates `opencode.json` from the composed models, so the
  # operator's OpenCode session carries this model and provider.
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
}
