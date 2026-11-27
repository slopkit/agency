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
    layers.operator-kit
  ];
}
