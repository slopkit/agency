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
{
  lib,
  layers,
  pkgs,
  ...
}:
let
  # The Flue-free runtime dependencies the shared tool bodies import. Same npm
  # derivation as `layers/agency`, but it composes no `flue`: `--omit=dev
  # `--omit=peer` drops the `@flue/*` peers, leaving just `pg` and the agency
  # runtime deps. The tool sources come from the `files` entries at the bottom.
  agencyTools = pkgs.buildNpmPackage {
    pname = "slopkit-agency-operator-tools";
    version = "0.2.1";
    src = lib.fileset.toSource {
      root = ../..;
      fileset = lib.fileset.unions [
        ../../package.json
        ../../package-lock.json
        ../../.npmrc
      ];
    };
    npmDepsHash = "sha256-3mhWs/QNRhDfOWI07eb3gLaII3+W4sR2+MI3cZZukiw=";
    nodejs = pkgs.nodejs_26;
    dontNpmBuild = true;
    npmInstallFlags = [
      "--omit=dev"
      "--omit=peer"
    ];
    installPhase = ''
      runHook preInstall
      mkdir -p $out/lib/node_modules
      cp -a node_modules/. $out/lib/node_modules/
      runHook postInstall
    '';
  };

  # The tool bodies the adapters import are installed as `files` under
  # `$HOME/.opencode/kit/`; see the bottom of this layer.

  # The adapters read `@slopkit/agency/<path>.ts`; in the session they must
  # read `$HOME/.opencode/kit/<path>.ts`. The swap is a literal prefix
  # replacement — no regex, so nothing to get wrong. The repo sources keep the
  # bare form and resolve for `tsc` through `package.json` `exports`.
  #
  # `builtins.toFile` returns a store *path*, which is what
  # `tools.<name>.source` is typed as; a derivation here fails evaluation.
  rewriteTool =
    src:
    builtins.toFile "bot-operator-tool-${baseNameOf src}" (
      builtins.replaceStrings [ "\"@slopkit/agency/" ] [ "\"../kit/" ] (builtins.readFile src)
    );

in
{
  description = "Operator toolkit: GitLab host/token, DeepSeek model, shell tools. No Flue, no MCP.";
  compose = [ layers.git ];

  # How this layer's tools look on a session page.
  chatModules = [ ../../src/chat/cards.tsx ];

  secrets = {
    GITLAB_TOKEN = {
      description = "GitLab PAT for the operator (KIT_TOKEN_OPERATOR)";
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
  # stakes for a shell an agent is told to work in, and `rg` backs memory_grep.
  # `glab` stays here rather than via `layers.gitlab` so only the operator and the
  # steward compose that layer. OpenCode itself comes from the `opencode` layer.
  packages = [
    pkgs.nodejs_26
    pkgs.gnused
    pkgs.gawk
    pkgs.diffutils
    pkgs.ripgrep
    pkgs.glab
    # GitHub sessions (`KIT_FORGE=github`): `gh` reads `GITHUB_TOKEN`.
    pkgs.gh
  ];

  # `layers/opencode` generates `opencode.json` from the composed models, so the
  # operator's OpenCode session carries this model and provider.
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
    "mr-update-description" = {
      description = "Write one owned section of a merge request description (plan, execution, or docs body).";
      source = rewriteTool ../../src/tools/opencode/mr-update-description.ts;
    };
    "mr-merge" = {
      description = "Merge a merge request when its pipeline is green (or there is none).";
      source = rewriteTool ../../src/tools/opencode/mr-merge.ts;
    };
    "mr-ask-human" = {
      description = "Ask a human for a decision: applies human::question and posts the question.";
      source = rewriteTool ../../src/tools/opencode/mr-ask-human.ts;
    };
    "mr-restart-job" = {
      description = "Restart a failed CI job of this session's merge request, at most twice per commit.";
      source = rewriteTool ../../src/tools/opencode/mr-restart-job.ts;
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
    "session-transcript-window" = {
      description = "Read one session stream as a line-addressed window from a human turn.";
      source = rewriteTool ../../src/tools/opencode/session-transcript-window.ts;
    };
    "session-transcript-output" = {
      description = "Resolve a transcript window's out:<batch>.<index> reference.";
      source = rewriteTool ../../src/tools/opencode/session-transcript-output.ts;
    };
    "session-stop" = {
      description = "Stop a Rig agent session by deleting it (aborts the run and wipes it). Never re-dispatches.";
      source = rewriteTool ../../src/tools/opencode/session-stop.ts;
    };
    "session-subscribe" = {
      description = "Subscribe this session to a project's pipeline or merge-request events.";
      source = rewriteTool ../../src/tools/opencode/session-subscribe.ts;
    };
    "session-unsubscribe" = {
      description = "Clear this session's subscriptions: one exact target, or all of them.";
      source = rewriteTool ../../src/tools/opencode/session-unsubscribe.ts;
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
    "memory-grep" = {
      description = "Search the group memory wiki.";
      source = rewriteTool ../../src/tools/opencode/memory-grep.ts;
    };
    "memory-list" = {
      description = "List pages under a memory wiki scope.";
      source = rewriteTool ../../src/tools/opencode/memory-list.ts;
    };
    "memory-ask" = {
      description = "Ask the shared memory a question; a separate agent that has read it answers.";
      source = rewriteTool ../../src/tools/opencode/memory-ask.ts;
    };
    "memory-projects" = {
      description = "List the project knowledge bases in the memory wiki.";
      source = rewriteTool ../../src/tools/opencode/memory-projects.ts;
    };
  };

  # `$HOME/.opencode/kit` holds the mirrored tool core, and `node_modules` the
  # one runtime dependency (`pg`). Both are plain writable dirs at the session
  # home, so nothing lands under a read-only opencode store path.
  # The tool bodies the adapters import, installed at `$HOME/.opencode/kit/` so
  # each adapter's `../kit/...` resolves. One `files` entry per file.
  #
  # `files`, not `copies`: the opencode layer `initCapture`s `.opencode`
  # wholesale, and that capture replaces any `copies` entry beneath it, so a
  # `copies."\.opencode/kit"` entry never reaches the session (it is absent from
  # `copies.json`, which lists `.opencode` pointing at the init-home). `files`
  # are written into the materialized tree, which is what gets captured.
  #
  # The list is the adapters' transitive local imports plus the ones the ACL row
  # in `src/tools/acl.ts` needs. `flake-checks` only asserts this fixed list, so
  # the gate is the `test-node` unit test "mirrors every file an adapter reaches
  # into the operator kit", which walks the real import graph.
  files.".opencode/kit/agent-ci/conversation-id.ts".source = ../../src/agent-ci/conversation-id.ts;
  files.".opencode/kit/agents/identities.ts".source = ../../src/agents/identities.ts;
  files.".opencode/kit/agents/machine-username.ts".source = ../../src/agents/machine-username.ts;
  files.".opencode/kit/errors.ts".source = ../../src/errors.ts;
  files.".opencode/kit/forge/ci-failure.ts".source = ../../src/forge/ci-failure.ts;
  files.".opencode/kit/forge/gitlab.ts".source = ../../src/forge/gitlab.ts;
  files.".opencode/kit/forge/types.ts".source = ../../src/forge/types.ts;
  files.".opencode/kit/forge/note-role.ts".source = ../../src/forge/note-role.ts;
  files.".opencode/kit/forge/from-env.ts".source = ../../src/forge/from-env.ts;
  files.".opencode/kit/forge/github.ts".source = ../../src/forge/github.ts;
  files.".opencode/kit/forge/github-labels.ts".source = ../../src/forge/github-labels.ts;
  files.".opencode/kit/forge/vocabulary.ts".source = ../../src/forge/vocabulary.ts;
  files.".opencode/kit/forge/verdict-checks.ts".source = ../../src/forge/verdict-checks.ts;
  files.".opencode/kit/github/http.ts".source = ../../src/github/http.ts;
  files.".opencode/kit/gitlab/blocked-by.ts".source = ../../src/gitlab/blocked-by.ts;
  files.".opencode/kit/gitlab/client.ts".source = ../../src/gitlab/client.ts;
  files.".opencode/kit/gitlab/env.ts".source = ../../src/gitlab/env.ts;
  files.".opencode/kit/gitlab/http.ts".source = ../../src/gitlab/http.ts;
  files.".opencode/kit/gitlab/janitor-lane.ts".source = ../../src/gitlab/janitor-lane.ts;
  files.".opencode/kit/gitlab/guardian-lane.ts".source = ../../src/gitlab/guardian-lane.ts;
  files.".opencode/kit/gitlab/labels.ts".source = ../../src/gitlab/labels.ts;
  files.".opencode/kit/gitlab/merged-labels.ts".source = ../../src/gitlab/merged-labels.ts;
  files.".opencode/kit/gitlab/mr-context-rows.ts".source = ../../src/gitlab/mr-context-rows.ts;
  files.".opencode/kit/gitlab/mr-context.ts".source = ../../src/gitlab/mr-context.ts;
  files.".opencode/kit/gitlab/mr-history.ts".source = ../../src/gitlab/mr-history.ts;
  files.".opencode/kit/gitlab/report-read.ts".source = ../../src/gitlab/report-read.ts;
  files.".opencode/kit/gitlab/retry.ts".source = ../../src/gitlab/retry.ts;
  files.".opencode/kit/gitlab/start-note.ts".source = ../../src/gitlab/start-note.ts;
  files.".opencode/kit/gitlab/status-machine.ts".source = ../../src/gitlab/status-machine.ts;
  files.".opencode/kit/indexer/registry.ts".source = ../../src/indexer/registry.ts;
  files.".opencode/kit/indexer/slug.ts".source = ../../src/indexer/slug.ts;
  files.".opencode/kit/memory/backend.ts".source = ../../src/memory/backend.ts;
  files.".opencode/kit/memory/core.ts".source = ../../src/memory/core.ts;
  files.".opencode/kit/memory/gitlab-api.ts".source = ../../src/memory/gitlab-api.ts;
  files.".opencode/kit/memory/github-api.ts".source = ../../src/memory/github-api.ts;
  files.".opencode/kit/memory/mcp-call.ts".source = ../../src/memory/mcp-call.ts;
  files.".opencode/kit/memory/operator-layer.ts".source = ../../src/memory/operator-layer.ts;
  files.".opencode/kit/memory/paths.ts".source = ../../src/memory/paths.ts;
  files.".opencode/kit/memory/repo.ts".source = ../../src/memory/repo.ts;
  files.".opencode/kit/memory/store.ts".source = ../../src/memory/store.ts;
  files.".opencode/kit/roles.ts".source = ../../src/roles.ts;
  files.".opencode/kit/runtime/session.ts".source = ../../src/runtime/session.ts;
  files.".opencode/kit/runtime/session-control.ts".source = ../../src/runtime/session-control.ts;
  files.".opencode/kit/runtime/session-namespace.ts".source = ../../src/runtime/session-namespace.ts;
  files.".opencode/kit/subscriptions/match.ts".source = ../../src/subscriptions/match.ts;
  files.".opencode/kit/subscriptions/store.ts".source = ../../src/subscriptions/store.ts;
  files.".opencode/kit/subscriptions/types.ts".source = ../../src/subscriptions/types.ts;
  files.".opencode/kit/sync/frontmatter.ts".source = ../../src/sync/frontmatter.ts;
  files.".opencode/kit/tools/acl.ts".source = ../../src/tools/acl.ts;
  files.".opencode/kit/tools/context.ts".source = ../../src/tools/context.ts;
  files.".opencode/kit/tools/metadata.ts".source = ../../src/tools/metadata.ts;
  files.".opencode/kit/tools/core/acl.ts".source = ../../src/tools/core/acl.ts;
  files.".opencode/kit/tools/core/blocked-handoff.ts".source =
    ../../src/tools/core/blocked-handoff.ts;
  files.".opencode/kit/tools/core/description.ts".source = ../../src/tools/core/description.ts;
  files.".opencode/kit/tools/core/gitlab-actions.ts".source = ../../src/tools/core/gitlab-actions.ts;
  files.".opencode/kit/tools/core/links.ts".source = ../../src/tools/core/links.ts;
  files.".opencode/kit/tools/core/merge-push.ts".source = ../../src/tools/core/merge-push.ts;
  files.".opencode/kit/tools/core/project-root.ts".source = ../../src/tools/core/project-root.ts;
  files.".opencode/kit/tools/core/restart-job.ts".source = ../../src/tools/core/restart-job.ts;
  files.".opencode/kit/tools/core/session-transcripts.ts".source =
    ../../src/tools/core/session-transcripts.ts;
  files.".opencode/kit/tools/core/transcript-window.ts".source =
    ../../src/tools/core/transcript-window.ts;
  files.".opencode/kit/tools/core/session-stop.ts".source = ../../src/tools/core/session-stop.ts;
  files.".opencode/kit/tools/core/set-status.ts".source = ../../src/tools/core/set-status.ts;
  files.".opencode/kit/tools/core/subscriptions.ts".source = ../../src/tools/core/subscriptions.ts;
  files.".opencode/kit/tools/core/web-search.ts".source = ../../src/tools/core/web-search.ts;
  files.".opencode/kit/tools/step.ts".source = ../../src/tools/step.ts;
  files.".opencode/kit/tools/opencode/shared.ts".source = ../../src/tools/opencode/shared.ts;
  files.".opencode/kit/tools/types.ts".source = ../../src/tools/types.ts;
  files.".opencode/kit/util/comma-list.ts".source = ../../src/util/comma-list.ts;
  files.".opencode/kit/util/day.ts".source = ../../src/util/day.ts;
  files.".opencode/kit/util/fs.ts".source = ../../src/util/fs.ts;
  files.".opencode/kit/util/process.ts".source = ../../src/util/process.ts;
  files.".opencode/kit/util/timeout.ts".source = ../../src/util/timeout.ts;

  # `pg` backs the transcripts body and needs a store *tree*, so it goes
  # through the generator's `links` (a `files` entry is a single file).
  #
  # `@slopkit/runtime-client` backs `session_stop`'s client factory and is the
  # same kind of thing: a production dependency already inside `agencyTools`,
  # reachable only if linked. `@slopkit/runtime-client@0.4.2` declares no
  # dependencies, so this one directory is the whole package — there is no
  # subtree to link.
  #
  # Both at `$HOME/node_modules/...`, not `.opencode/node_modules/...`: the
  # opencode layer `initCapture`s `.opencode/node_modules` wholesale, which
  # replaces anything a layer puts there (the same reason the kit is `files`).
  # Node still finds them — resolution walks up from `.opencode/tools/` to
  # `$HOME/node_modules`.
  materializeGenerator = _: {
    links."node_modules/pg" = "${agencyTools}/lib/node_modules/pg";
    links."node_modules/@slopkit/runtime-client" =
      "${agencyTools}/lib/node_modules/@slopkit/runtime-client";
  };
}
