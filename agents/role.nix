# Shared Agency role agent module. Compose: unslop + agency (agency pulls
# flue+git) + memory (rig's: the mem service and `ask`) + slopkit-feedback (Mob,
# active only for projects in KIT_FEEDBACK_PROJECTS: the relay forwards the
# key to those alone).
{ role, description }:
{ layers, ... }:
let
  avatars = import ./avatars.nix;
in
{
  agent = {
    name = "agency-${role}";
    inherit description;
    avatar = avatars.${role} or "";
    compose = [
      layers.unslop
      layers.agency
      layers.memory
      layers.slopkit-feedback
    ];
    services.flue.env.FLUE_AGENT_MODULE =
      "/lib/node_modules/@slopkit/agency/src/agents/${role}.ts";
    # The mem service serves this role's `roles/<role>/` scope and commits as
    # the role's bot, for shared pages too.
    services.mem.env = {
      MEM_ROLE = role;
      GIT_AUTHOR_NAME = "bot-${role}";
      GIT_AUTHOR_EMAIL = "bot-${role}@slopkit.dev";
      GIT_COMMITTER_NAME = "bot-${role}";
      GIT_COMMITTER_EMAIL = "bot-${role}@slopkit.dev";
    };
    # `ask` names the asking role to the shared memory-ask session.
    services.mem-ask.env.MEM_ROLE = role;
  };
}
