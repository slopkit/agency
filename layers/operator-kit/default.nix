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
  # The Flue-free runtime dependencies the shared tool bodies import. Same npm
  # derivation as `layers/agency`, but it composes no `flue`: `--omit=dev
  # `--omit=peer` drops the `@flue/*` peers, leaving just `pg` and the agency
  # runtime deps. The repo sources come from `agencyKit` below, not from here.
  agencyTools = pkgs.buildNpmPackage {
    pname = "slopkit-agency-operator-tools";
    version = "0.1.0";
    src = lib.fileset.toSource {
      root = ../..;
      fileset = lib.fileset.unions [
        ../../package.json
        ../../package-lock.json
        ../../.npmrc
      ];
    };
    npmDepsHash = "sha256-kQUgv5wv6SdXUSpB1b+ZuylX6lhsHYVA0HT4rxvX1ZY=";
    nodejs = pkgs.nodejs_26;
    dontNpmBuild = true;
    npmInstallFlags = [ "--omit=dev" "--omit=peer" ];
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/node_modules
      cp -a node_modules/. $out/lib/node_modules/
      runHook postInstall
    '';
  };

  # The shared Flue-free tool bodies, installed where the adapters can reach
  # them. They cannot sit under `node_modules`: each adapter is copied to
  # `$HOME/.opencode/tools/` as a standalone source, and Node's type stripping
  # refuses files under `node_modules`. `$HOME/.opencode/kit` is a plain
  # directory, so its sources are stripped like any other.
  #
  # `kitSrc` is a scoped source, not `${../..}`: interpolating the repo root
  # would copy `flake.nix`, which references this layer, into this derivation's
  # input and recurse (`error: stack overflow; max-call-depth exceeded`).
  #
  # The adapters import `../kit/...` after `rewriteTool` repoints the bare
  # `@slopkit/agency/...` specifiers in the repo source. In-repo the bare form
  # stays, so `tsc` resolves it through `package.json` `exports`.
  kitSrc = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ../../package.json
      ../../src
    ];
  };
  agencyKit = pkgs.runCommand "kit-operator-agency-kit" { } ''
    mkdir -p "$out/kit" "$out/node_modules"
    cp -a ${kitSrc}/src/. "$out/kit/"
    cp -a ${kitSrc}/package.json "$out/kit/package.json"
    cp -a ${agencyTools}/lib/node_modules/. "$out/node_modules/"
  '';

  # Repoint one adapter's bare specifiers at the mirrored `kit` tree:
  # `"@slopkit/agency/<p>"` becomes `"../kit/<p>.ts"`. Every bare specifier
  # targets a `.ts` file, so the rewrite appends the extension the repo source
  # omits.
  #
  # `rewriteTool` returns a store *path* (`builtins.toFile`), not a derivation:
  # `tools.<name>.source` is typed `lib.types.path` and materialize `cp`s it,
  # so a derivation here fails evaluation.
  #
  # `builtins.split` alternates literal strings with each match's group list:
  # `[ "before" [ whole group1 ] "after" ]`.
  rewriteSpecifiers = text:
    builtins.foldl' (
      acc: part:
      if builtins.isString part then
        acc + part
      else
        acc + "../kit/" + builtins.elemAt part 1 + ".ts\""
    ) "" (builtins.split "@slopkit/agency/([^\"]*)\"" text);
  rewriteTool = src:
    builtins.toFile "kit-operator-tool-${baseNameOf src}"
      (rewriteSpecifiers (builtins.readFile src));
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
      source = rewriteTool ../../src/tools/opencode/mr-comment.ts;
    };
    "mr-set-status" = {
      description = "Set any status on a merge request (operator authority, not a state-machine edge).";
      source = rewriteTool ../../src/tools/opencode/mr-set-status.ts;
    };
    "mr-open-draft" = {
      description = "Create a draft merge request from plan/spec/docs files.";
      source = rewriteTool ../../src/tools/opencode/mr-open-draft.ts;
    };
    "mr-merge" = {
      description = "Merge a merge request when its pipeline is green (or there is none).";
      source = rewriteTool ../../src/tools/opencode/mr-merge.ts;
    };
    "git-push-branch" = {
      description = "Commit local file changes and push them to a branch via the GitLab API.";
      source = rewriteTool ../../src/tools/opencode/git-push-branch.ts;
    };
    "spec-split-to-plans" = {
      description = "Write milestone/epic/task plan files under .slopkit/plans/.";
      source = rewriteTool ../../src/tools/opencode/spec-split-to-plans.ts;
    };
    "session-transcripts" = {
      description = "Read other agents' Flue session history (Postgres).";
      source = rewriteTool ../../src/tools/opencode/session-transcripts.ts;
    };
    "web-search" = {
      description = "Search the public web with Brave.";
      source = rewriteTool ../../src/tools/opencode/web-search.ts;
    };
    "memory-read" = {
      description = "Read one page from the group memory wiki.";
      source = rewriteTool ../../src/tools/opencode/memory-read.ts;
    };
    "memory-write" = {
      description = "Create or update a page in the group memory wiki.";
      source = rewriteTool ../../src/tools/opencode/memory-write.ts;
    };
    "memory-search" = {
      description = "Search the group memory wiki.";
      source = rewriteTool ../../src/tools/opencode/memory-search.ts;
    };
    "memory-list" = {
      description = "List pages under a memory wiki scope.";
      source = rewriteTool ../../src/tools/opencode/memory-list.ts;
    };
  };

  # `$HOME/.opencode/kit` holds the mirrored tool core, and `node_modules` the
  # one runtime dependency (`pg`). Both are plain writable dirs at the session
  # home, so nothing lands under a read-only opencode store path.
  materializeGenerator = _: {
    copies.".opencode/kit" = "${agencyKit}/kit";
    copies."node_modules" = "${agencyKit}/node_modules";
  };
}
