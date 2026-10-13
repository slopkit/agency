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
let
  # Flue-free agency sources for the operator's OpenCode tool adapters.
  #
  # `layers/opencode` installs each `tools.<name>.source` as a standalone file
  # at `$HOME/.opencode/tools/<name>.ts` (rig `layers/opencode/files.nix`), so an
  # adapter cannot import a sibling source file by relative path. Its imports
  # are bare (`@slopkit/agency/...`), resolved from `$HOME/.opencode/node_modules`;
  # this package provides them.
  #
  # Same npm derivation as `layers/agency`, but it does not compose `flue`:
  # `--omit=dev --omit=peer` drops the `@flue/*` peers, and the Flue-free tool
  # core imports only `pg` plus `node:*`.
  agencySrc = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ../../package.json
      ../../package-lock.json
      ../../.npmrc
      ../../src
    ];
  };
  agencyTools = pkgs.buildNpmPackage {
    pname = "slopkit-agency-operator-tools";
    version = "0.1.0";
    src = agencySrc;
    npmDepsHash = "sha256-kQUgv5wv6SdXUSpB1b+ZuylX6lhsHYVA0HT4rxvX1ZY=";
    nodejs = pkgs.nodejs_26;
    dontNpmBuild = true;
    npmInstallFlags = [ "--omit=dev" "--omit=peer" ];
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/node_modules/@slopkit/agency
      cp -a package.json package-lock.json src node_modules \
        $out/lib/node_modules/@slopkit/agency/
      runHook postInstall
    '';
  };
in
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

  # The adapters import `@slopkit/agency/...` as bare specifiers, so the package
  # must be resolvable from `$HOME/.opencode/tools/`. Node walks up to
  # `$HOME/.opencode/node_modules`; the opencode layer copies its own
  # `node_modules` there, and this `copies` entry adds `@slopkit` beside it.
  # `operator-kit` is last in the operator's compose list, so its copy runs
  # after the opencode layer's and merges into the existing tree rather than
  # replacing it.
  materializeGenerator = _: {
    copies.".opencode/node_modules/@slopkit" =
      pkgs.runCommand "kit-operator-opencode-node-modules" { } ''
        mkdir -p "$out"
        cp -a ${agencyTools}/lib/node_modules/@slopkit/. "$out/"
      '';
  };

  # The operator's agency tools, reached through OpenCode's `tool({...})`
  # adapters. Declared *here*, on the layer the operator composes, not on
  # `layers/agency`: the operator never composes `agency` (CI enforces this in
  # `check-agency-operator-opencode`), so a `tools.*` block there would never
  # reach the session and the operator's surface would come up empty.
  #
  # The key is the tool name OpenCode installs as `.opencode/tools/<name>.ts`;
  # the set must equal the `operator` row of `src/tools/acl.ts` (asserted in
  # `src/tools/opencode/adapters.test.ts`).
  tools = {
    "mr-comment" = {
      description = "Post a comment on a merge request.";
      source = ../../src/tools/opencode/mr-comment.ts;
    };
    "mr-set-status" = {
      description = "Set any status on a merge request (operator authority, not a state-machine edge).";
      source = ../../src/tools/opencode/mr-set-status.ts;
    };
    "mr-open-draft" = {
      description = "Create a draft merge request from plan/spec/docs files.";
      source = ../../src/tools/opencode/mr-open-draft.ts;
    };
    "mr-merge" = {
      description = "Merge a merge request when its pipeline is green (or there is none).";
      source = ../../src/tools/opencode/mr-merge.ts;
    };
    "git-push-branch" = {
      description = "Commit local file changes and push them to a branch via the GitLab API.";
      source = ../../src/tools/opencode/git-push-branch.ts;
    };
    "spec-split-to-plans" = {
      description = "Write milestone/epic/task plan files under .slopkit/plans/.";
      source = ../../src/tools/opencode/spec-split-to-plans.ts;
    };
    "session-transcripts" = {
      description = "Read other agents' Flue session history (Postgres).";
      source = ../../src/tools/opencode/session-transcripts.ts;
    };
    "web-search" = {
      description = "Search the public web with Brave.";
      source = ../../src/tools/opencode/web-search.ts;
    };
    "memory-read" = {
      description = "Read one page from the group memory wiki.";
      source = ../../src/tools/opencode/memory-read.ts;
    };
    "memory-write" = {
      description = "Create or update a page in the group memory wiki.";
      source = ../../src/tools/opencode/memory-write.ts;
    };
    "memory-search" = {
      description = "Search the group memory wiki.";
      source = ../../src/tools/opencode/memory-search.ts;
    };
    "memory-list" = {
      description = "List pages under a memory wiki scope.";
      source = ../../src/tools/opencode/memory-list.ts;
    };
  };
}
