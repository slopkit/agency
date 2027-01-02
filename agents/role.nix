# Shared Agency role agent module. Compose: unslop + agency (agency pulls
# flue+git) + memory (mem's: the mem service and `ask`) + ask (smartass's: questions
# about the products' docs) + slopkit-feedback (Mob,
# active only for projects in KIT_FEEDBACK_PROJECTS: the relay forwards the
# key to those alone) + rust-cache (reads the Rust work that CI compiled; the
# token is absent for hosted tenants).
{ role, description }:
{ layers, ... }:
let
  avatars = import ./avatars.nix;
  # What `ask` can be asked about: the products whose release publishes a
  # snapshot of its docs.
  corpus =
    name:
    "${name}=https://gitlab.techtailors.net/api/v4/projects/slopkit%2F${name}/packages/generic/smartass-${name}";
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
      layers.ask
      layers.slopkit-feedback
      layers.rust-cache
    ];
    services.flue.env.FLUE_AGENT_MODULE = "/lib/node_modules/@slopkit/agency/src/agents/${role}.ts";
    # Rig's Flue server stops a run once its model calls cost this much (USD),
    # keeping the total in the runtime's database, and calls the role module's
    # `onRunCostLimit`, which posts one note on the MR (src/agents/run-limits.ts).
    services.flue.env.FLUE_RUN_COST_LIMIT_USD = "1";
    # The ask layer's service. A template address, as the memory layer's are:
    # the runtime rebinds it per session.
    services.flue.env.ASK_MCP_URL = "http://127.0.0.1:7344/mcp";
    services.ask.env.SMARTASS_CORPORA = builtins.concatStringsSep " " (
      map corpus [
        "mem"
        "pot"
        "rig"
      ]
    );
    # The mem service serves this role's `roles/<role>/` scope and commits as
    # the role's bot, for shared pages too.
    services.mem.env = {
      MEM_ROLE = role;
      GIT_AUTHOR_NAME = "bot-${role}";
      GIT_AUTHOR_EMAIL = "bot-${role}@slopkit.dev";
      GIT_COMMITTER_NAME = "bot-${role}";
      GIT_COMMITTER_EMAIL = "bot-${role}@slopkit.dev";
    };
    # What git in the role's shell commits as (`EVERY_ROLE_SHELL_ENV` passes it
    # on). The push tool brings its own identity, but `git merge` and a local
    # commit failed without one ("Please tell me who you are") and roles made
    # names up. System scope, so that a repository's own settings win.
    services.flue.env.GIT_CONFIG_SYSTEM = "${builtins.toFile "gitconfig" ''
      [user]
        name = bot-${role}
        email = bot-${role}@slopkit.dev
    ''}";
    # `ask` names the asking role to the shared memory-ask session.
    services.mem-ask.env.MEM_ROLE = role;
  };
}
