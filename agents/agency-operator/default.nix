# agent.name = agency-operator
#
# Does not import `../role.nix`: that composes `layers.agency`, which pulls in
# `flue`, injects `FLUE_DB_MODULE`, and sets `FLUE_AGENT_MODULE`. The operator's
# work service is OpenCode, so it composes no `flue` layer and sets no Flue env.
#
# `agent.*` are dotted attribute names (`agent.compose`, not `agent = { … }`);
# the latter would define the non-existent option `agent.agent`.
{ layers, ... }:
let
  avatars = import ../avatars.nix;
in
{
  agent.name = "agency-operator";
  agent.description = "Agency operator: chat-driven multi-repo orchestrator.";
  agent.avatar = avatars.operator or "";

  # `opencode` declares the ACP work service (`work.kind = "acp"`), so with no
  # `flue` composed it is the only work service and the session runs on it.
  #
  # `operator-kit` is last so its `GITLAB_HOST` default
  # (`gitlab.techtailors.net`) wins over `layers.gitlab`'s `gitlab.com`: later
  # compose entries take precedence when the same secret name is declared in
  # two layers.
  agent.compose = [
    layers.unslop
    layers.gitlab
    layers.opencode
    layers.devenv
    layers.writing
    layers.operator-skills
    layers.superpowers
    layers.osmani-browser
    layers.osmani-security
    layers.impeccable
    layers.mattpocock-research
    layers.brave-search
    layers.protector
    layers.quickpage
    layers.agent-browser
    layers.rust-cache
    layers.operator-kit
    # mem's memory services (the mem service and `ask`), the same ones the
    # Flue roles mount. OpenCode reaches them through the operator-kit
    # `memory-*` tools, which read the two URLs below from their env.
    layers.memory-services
  ];

  # The mem service serves `roles/operator/` and commits as the operator's bot.
  agent.services.mem.env = {
    MEM_ROLE = "operator";
    MEM_HARNESS = "opencode";
    GIT_AUTHOR_NAME = "bot-operator";
    GIT_AUTHOR_EMAIL = "bot-operator@slopkit.dev";
    GIT_COMMITTER_NAME = "bot-operator";
    GIT_COMMITTER_EMAIL = "bot-operator@slopkit.dev";
  };
  # `ask` names the asking role to the shared memory-ask session.
  agent.services.mem-ask.env.MEM_ROLE = "operator";
  # Template addresses; the runtime rebinds them per session in every
  # service's env, OpenCode's included.
  agent.services.opencode.env = {
    # As in ../role.nix: what git in the shell commits as.
    GIT_CONFIG_SYSTEM = "${builtins.toFile "gitconfig" ''
      [user]
        name = bot-operator
        email = bot-operator@slopkit.dev
    ''}";
    MEM_MCP_URL = "http://127.0.0.1:7341/mcp";
    MEM_ASK_MCP_URL = "http://127.0.0.1:7343/mcp";
  };
}
