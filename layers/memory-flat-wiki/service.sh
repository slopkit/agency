# The memory-flat-wiki layer's `mem` service (slopkit/mem). Run by
# writeShellApplication, so errexit, nounset and pipefail are on.
#
# KIT_MEMORY_BACKEND=layer (set at session create for a group in
# KIT_MEMORY_LAYER_GROUPS): serve the group's kit-memory-flat-wiki repo,
# cloned into $MEM_ROOT on first use, pushed with the role's GitLab token.
# Otherwise serve `none`, so a built-in session clones nothing; that is also
# what runs when rig warms the service at build time.
#
# KIT_MEMORY_SYSTEM=tiered (set with the layer at create for a project in
# KIT_MEMORY_TIERED_PROJECTS): serve mem's tiered system from the group's
# kit-memory-tiered repo instead (KIT_MEMORY_TIERED_PROJECT). KIT_MEMORY_PROJECT
# names the flat-wiki repo the run timeline goes to, so it does not apply here.
listen=${MEM_LISTEN:-127.0.0.1:7341}

if [ "${KIT_MEMORY_BACKEND:-}" != "layer" ]; then
  # mem refuses `--system none` with a remote preset.
  unset MEM_REMOTE MEM_BRANCH MEM_GIT_TOKEN
  exec mem mcp --system none --http "$listen" --harness flue
fi

# The runtime sets the CA bundle for git; a session without it still verifies.
if [ -z "${GIT_SSL_CAINFO:-}" ] && [ -f /etc/ssl/certs/ca-bundle.crt ]; then
  export GIT_SSL_CAINFO=/etc/ssl/certs/ca-bundle.crt
fi
system=flat-wiki
project=${KIT_MEMORY_PROJECT:-kit-memory-flat-wiki}
if [ "${KIT_MEMORY_SYSTEM:-}" = "tiered" ]; then
  system=tiered
  project=${KIT_MEMORY_TIERED_PROJECT:-kit-memory-tiered}
fi
export MEM_ROOT="${MEM_ROOT:-$HOME/.mem/$system}"
# The group and the flat-wiki project resolve as memoryGroupFromEnv and
# memoryProjectFromEnv do (src/memory/backend.ts): KIT_MEMORY_GROUP,
# CI_PROJECT_NAMESPACE, the dirname of CI_PROJECT_PATH, then slopkit.
group=${KIT_MEMORY_GROUP:-${CI_PROJECT_NAMESPACE:-}}
if [ -z "$group" ]; then
  path=${CI_PROJECT_PATH:-}
  case "$path" in
    ?*/*) group=${path%/*} ;;
  esac
fi
export MEM_REMOTE="${MEM_REMOTE:-https://${GITLAB_HOST:-gitlab.techtailors.net}/${group:-slopkit}/${project}.git}"
# mem hands the token to git through an env-only credential helper.
export MEM_GIT_TOKEN="${MEM_GIT_TOKEN:-${GITLAB_TOKEN:-}}"
# MEM_ROLE and the GIT_AUTHOR_*/GIT_COMMITTER_* identity come from the role.
exec mem mcp --system "$system" --http "$listen" --harness flue
