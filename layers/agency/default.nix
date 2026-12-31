# Agency layer — secrets, network, DeepSeek default, and @slopkit/agency.
# Lives in the Agency repo (not slopkit-rig). Role flakes import this module.
{
  lib,
  layers,
  pkgs,
  ...
}:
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
    version = "0.2.1";
    src = agencySrc;
    npmDepsHash = "sha256-3mhWs/QNRhDfOWI07eb3gLaII3+W4sR2+MI3cZZukiw=";
    nodejs = pkgs.nodejs_26;
    dontNpmBuild = true;
    npmInstallFlags = [
      "--omit=dev"
      "--omit=peer"
    ];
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
  description = "Agency toolkit: GitLab host/token, Flue DB, model keys, @slopkit/agency. No MCP.";
  compose = [
    layers.flue
    layers.git
  ];

  # Flue 2.x resolveAgentModule / db only accept filesystem paths. Role agents
  # overlay FLUE_AGENT_MODULE onto this service.
  services.flue.env.FLUE_DB_MODULE = "/lib/node_modules/@slopkit/agency/db.ts";

  # CI-shaped env from the session context, consumed by the GitLab tools.
  # The layer names the mappings; the runtime knows no key.
  contextEnv = {
    CI_PROJECT_ID = "projectId";
    CI_MERGE_REQUEST_IID = "mrIid";
    CI_PROJECT_PATH = "projectPath";
    CI_PROJECT_NAMESPACE = "namespace";
  };

  # How this layer's tools look on a session page.
  chatModules = [ ../../src/chat/cards.tsx ];

  secrets = {
    GITLAB_TOKEN = {
      description = "GitLab PAT for this agent role (KIT_TOKEN_<ROLE>)";
      required = true;
      secret = true;
    };
    GITLAB_WEBHOOK_TOKEN = {
      # The runtime reads it to check the kit-relay's trigger POST; no session
      # needs it, and Rig refuses it in a session's env.
      description = "GitLab webhook secret token (checks the kit-relay trigger POST; never in a session)";
      required = false;
      secret = true;
    };
    FLUE_DATABASE_URL = {
      description = "Postgres URL for Flue session state";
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
      description = "OpenAI API key when FLUE_MODEL uses openai/";
      required = false;
      secret = true;
    };
    ANTHROPIC_API_KEY = {
      description = "Anthropic API key when FLUE_MODEL uses anthropic/";
      required = false;
      secret = true;
    };
    FLUE_MODEL = {
      description = "Override the Flue model (e.g. deepseek/deepseek-v4-flash)";
      required = false;
    };
  };

  # Tools the shipped agent docs and scripts call: `scripts/wait-ci.sh` needs
  # `glab` and `grep`, `memory_grep` takes its `rg` path, and `sed`/`awk`/
  # `diff` are table stakes for a shell an agent is told to work in. Keep
  # `glab` here (not via `layers.gitlab`) so only the steward composes that
  # layer; see the flake `agency-session-tools` check for the pinned list.
  packages = [
    pkgs.nodejs_26
    agencyNpm
    pkgs.gnused
    pkgs.gawk
    pkgs.diffutils
    pkgs.ripgrep
    pkgs.glab
    # GitHub sessions (`KIT_FORGE=github`): `gh` reads `GITHUB_TOKEN`.
    pkgs.gh
  ];

  # Agency owns its webhook ingress, not the generic `gitlab` provider. The
  # kit-relay resolves roles/preflight/clone, then POSTs the normalized work
  # body here; the runtime trigger engine upserts the session and merges the
  # body into the session context (default contextOverrides = payload).
  triggerProvider = {
    id = "gitlab-agency";
    auth = {
      env = "GITLAB_WEBHOOK_TOKEN";
      header = "x-gitlab-token";
      hmac = null;
    };
    routes = [ { path = "webhooks/gitlab-agency/:trigger"; } ];
    kinds = {
      work = {
        match.headers."x-gitlab-event" = "work";
        dedup.header = "x-gitlab-event-uuid";
        dedup.payload = null;
      };
    };
  };

  triggers.work = {
    provider = "gitlab-agency";
    kind = "work";
    prompt = ./prompts/work.md;
  };

  models = {
    default = "deepseek/deepseek-v4-flash";
    providers.deepseek = {
      name = "DeepSeek";
      kind = "openai-compatible";
      baseURL = "https://api.deepseek.com/v1";
      apiKeyEnv = "DEEPSEEK_API_KEY";
      models = {
        deepseek-v4-flash = {
          name = "DeepSeek V4 Flash";
          # The model takes 1M tokens, but Flue compacts near the window and
          # every tool call resends the whole conversation: at 1M, role
          # sessions grew to 150k-385k tokens per call. 300k keeps them
          # compacting before that.
          contextWindow = 300000;
          # DeepSeek's list price (api-docs.deepseek.com/quick_start/pricing),
          # so each call's usage record carries what it cost. A cache miss is
          # billed as input; there is no cache-write charge. The peak is
          # 01:00-04:00 and 06:00-10:00 UTC on weekdays, at twice the price;
          # Chinese public holidays are off-peak and not modelled here.
          cost = {
            input = 0.15;
            output = 0.6;
            cacheRead = 0.003;
            peak = {
              hours = [
                "01:00-04:00"
                "06:00-10:00"
              ];
              input = 0.3;
              output = 1.2;
              cacheRead = 0.006;
            };
          };
        };
        deepseek-chat = {
          name = "DeepSeek Chat";
        };
        deepseek-reasoner = {
          name = "DeepSeek Reasoner";
        };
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
    fs.writeAllow = [
      "/workspace"
      "/home/agent"
    ];
  };

  files."AGENTS.md" = {
    source = ./AGENTS.md;
    mergeable = true;
  };
}
