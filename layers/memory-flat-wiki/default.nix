# memory-flat-wiki: the group memory as a session service next to Flue.
# `mem mcp --system flat-wiki` (slopkit/mem) serves read/write/search/list and
# the startup digest over MCP; a session created with KIT_MEMORY_SYSTEM=tiered
# gets `--system tiered` instead (write/supersede/forget/recall/grep/log/timeline/history).
# Agency mounts it in `src/agents/shared.ts` when the session's backend is
# `layer`, with the system's tool list (`memoryLayerFromEnv`), so Flue's env
# names only the URL. Factory form, like layers/protector: the caller injects
# the slopkit/mem flake.
{ mem }:
{ layers, pkgs, ... }:
let
  memPkg = mem.packages.${pkgs.stdenv.hostPlatform.system}.mem;
  service = pkgs.writeShellApplication {
    name = "mem-flat-wiki-service";
    runtimeInputs = [ memPkg pkgs.git pkgs.coreutils ];
    text = builtins.readFile ./service.sh;
  };
in
{
  description = "Group memory wiki over MCP: the mem flat-wiki service for Flue roles.";
  compose = [ layers.flue layers.git ];

  packages = [ memPkg service ];

  # Template address; the runtime rebinds it per session, in this service's
  # env and in Flue's (rig `rebind_services`).
  services.mem = {
    command = [ "mem-flat-wiki-service" ];
    env.MEM_LISTEN = "127.0.0.1:7341";
    ready = { tcp = "127.0.0.1:7341"; timeoutMs = 30000; };
  };

  services.flue.env = {
    MEM_MCP_URL = "http://127.0.0.1:7341/mcp";
  };

  # The wiki remote. This layer relies on the agency layer for `GITLAB_TOKEN`
  # (the role's PAT, which `service.sh` hands to mem as `MEM_GIT_TOKEN`),
  # `GITLAB_HOST` and `KIT_MEMORY_GROUP`; the agency layer allows the host too.
  # The PAT is the credential the built-in memory tools already write
  # kit-memory with, so this grants no new privilege. A project-scoped token
  # for the wiki repo is a later rollout item.
  sandbox.network.allow = [
    { domain = "gitlab.techtailors.net"; }
  ];
}
