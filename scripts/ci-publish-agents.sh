#!/usr/bin/env bash
# Download the latest `rig` CLI and publish (or dry-run) Agency images against
# slopkit/rig main. No slopkit-rig checkout: the CLI is the contract, so the
# workspace/agent input locks, the image build, and the publish all go through
# `rig` rather than hand-rolled nix invocations.
#
#   ci-publish-agents.sh                # every agents/agency-* role
#   ci-publish-agents.sh --layer NAME   # one composed layer by itself
#   ci-publish-agents.sh --print-refs   # the refs a run would write; needs nothing
set -euo pipefail

HOST="${RIG_IMAGE_HOST:-repo.slopkit.dev}"
REGISTRY_URL="${RIG_IMAGE_URL:-https://$HOST}"
TAG="${RIG_TAG:-${CI_COMMIT_SHORT_SHA:-dev}}"
SYSTEM="${RIG_SYSTEM:-x86_64-linux}"
DRY="${RIG_PUBLISH_DRY_RUN:-}"
KIT_FLAKE="${KIT_FLAKE:-git+https://gitlab.techtailors.net/slopkit/rig?ref=main}"

# The merge-request dry run builds this one role. The catalog attribute is what
# `rig` asks nix for; the failure helper names both when the build goes red.
DRY_ROLE="agency-developer"

# The separator every publish ref uses, printed in the trace's first line and
# emitted by `target_ref` below. The CLI reserved `@` for a runner on
# 2026-11-29 (slopkit/rig docs/adr/2026-11-29-universal-address-oci-images-adr.md),
# so a tag follows `:`; a ref with `@` is refused before the registry is read.
# The freshness read-back asks for a tag *card*, `name/tags/tag` for an agent
# and a layer alike (`src/ci/registry.ts` owns the address).
# Do not delete characters everywhere: the publish ref and the card address are
# different forms on purpose.
REF_SHAPE="name:tag"

# This run's start, taken once and before anything is published: the read-back
# compares every tag's registry timestamp with it. CI_PIPELINE_CREATED_AT is the
# pipeline's own clock; a local run falls back to now, which is the same thing
# for a one-script run.
STARTED="${CI_PIPELINE_CREATED_AT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"

# A budget belongs to the call that can hang, not to the job that contains it. A
# wedged `rig` call prints one intent line and then nothing until the runner
# kills the whole job two hours later. Each hangable call gets its own bound,
# printed before it starts, so a wedge ends in a line naming the step and the
# budget while someone is still working.
#
# The dry run builds one image; its merge-request job (`kit-publish-dry-run`)
# overrides that bound to 3600 s for a cold store. The publish is one call for
# every target and both tags, minutes long when warm. Its bound leaves room for
# a cold build, and for the update and one repair beside it inside the 2h job.
# Overridable so a check can trip a bound in seconds.
UPDATE_BUDGET="${KIT_PUBLISH_UPDATE_BUDGET:-600}"
BUILD_BUDGET="${KIT_PUBLISH_BUILD_BUDGET:-600}"
PUBLISH_BUDGET="${KIT_PUBLISH_BUDGET:-3000}"
# A bound alone lets a child that ignores TERM survive it; the grace is what
# ends such a child. `timeout --kill-after` sends KILL once the grace is up.
KILL_GRACE="${KIT_PUBLISH_KILL_GRACE:-30}"

# Arguments first, before this script needs a CLI, a credential, a registry or
# Node: `--print-refs` answers with an empty environment, which is what makes it
# a check a merge request can run. It sits above the `RIG_CLI_URL` requirement
# and above the download on purpose — a print run that reached either would
# prove nothing about the shape it prints.
LAYERS=()
PRINT_REFS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --layer)
      if [[ -z "${2:-}" ]]; then
        echo "ERROR: --layer needs a layer name"
        exit 1
      fi
      LAYERS+=("$2")
      shift 2
      ;;
    --print-refs)
      PRINT_REFS=1
      shift
      ;;
    *)
      echo "ERROR: unknown argument: $1"
      exit 1
      ;;
  esac
done

# Two target kinds share this script. The default is every role directory under
# agents/; `--layer NAME` publishes one composed layer by itself. Chromium needs
# the second kind: stock nixpkgs chromium is a ~213 MB NAR and a ~1.8 GB closure,
# an upload that can outlast the whole role publish. Publishing the layer alone,
# on the default branch, puts its closure in the repo cache once; every role
# publish after that finds the layer card unchanged and skips it.
if [[ ${#LAYERS[@]} -gt 0 ]]; then
  KIND="layer"
  TARGETS=("${LAYERS[@]}")
else
  KIND="agent"
  # The role list is the workspace itself: every directory under agents/. A list
  # typed into this script is what cost four images a day — the version that
  # pinned `--all` was one role short and blessed the skip.
  ROLES=()
  for dir in agents/agency-*/; do
    [[ -d "$dir" ]] || continue
    role="${dir#agents/agency-}"
    ROLES+=("${role%/}")
  done
  if [[ ${#ROLES[@]} -eq 0 ]]; then
    echo "ERROR: no agents/agency-* directories to publish"
    exit 1
  fi
  TARGETS=("${ROLES[@]}")
fi

# One pair of builders for every image a call names; the tags go beside them as
# `--tag`. `target_image` picks the pair for the run's kind; a fleet repair
# always names an agent, even inside a layer run. A shape this CLI refuses can
# only be changed here — and `src/ci/publish-agents.test.ts` pins the printed
# refs of an agent and of the chromium layer so such a change reds the merge
# request that makes it.
agent_image() { # role
  echo "$HOST/agents/agency-$1"
}

layer_image() { # layer
  echo "$HOST/layers/$1"
}

target_image() { # target
  if [[ "$KIND" == "layer" ]]; then
    layer_image "$1"
  else
    agent_image "$1"
  fi
}

if [[ -n "$PRINT_REFS" ]]; then
  # Refs and nothing else, one per line: the answer to "what would this run
  # write", with no CLI, no credential, no registry read and no Node.
  for target in "${TARGETS[@]}"; do
    for tag in latest "$TAG"; do
      echo "$(target_image "$target"):${tag}"
    done
  done
  exit 0
fi

RIG_CLI_URL="${RIG_CLI_URL:?set RIG_CLI_URL to the compiled rig download}"

# Every bound is coreutils `timeout`. Name a missing one here rather than
# letting the publish fail with 127 and call it a registry problem.
if ! command -v timeout >/dev/null 2>&1; then
  echo "ERROR: coreutils timeout not found; every rig call below is bounded with it"
  exit 1
fi

# The download stays silent on success: the trace's first line is the header, and
# the header names the CLI version, which only the downloaded binary can answer.
# It keeps a budget and a named failure all the same — a download that wedges
# used to leave no line at all until the job timeout — and its error line carries
# the URL and the status, which is everything the download knows. The job token
# comes on stdin: an argument would show it in the runner's process list.
download_status=0
timeout --kill-after="$KILL_GRACE" "$UPDATE_BUDGET" curl -fsSL \
  -H "Cache-Control: no-cache" \
  ${CI_JOB_TOKEN:+-H @-} \
  "$RIG_CLI_URL" -o ./rig <<<"JOB-TOKEN: ${CI_JOB_TOKEN:-}" || download_status=$?
if [[ $download_status -eq 124 || $download_status -eq 137 ]]; then
  echo "ERROR: rig CLI download from ${RIG_CLI_URL} exceeded its ${UPDATE_BUDGET}s budget; killed after a ${KILL_GRACE}s grace"
  exit 124
fi
if [[ $download_status -ne 0 ]]; then
  echo "ERROR: rig CLI download from ${RIG_CLI_URL} failed (status ${download_status}); slopkit/rig publish-cli must upload packages/generic/rig/latest/rig-linux-x64"
  exit 1
fi
chmod +x ./rig
./rig help >/dev/null

# Which release refused a ref belongs on the same line as the failure, not
# something a reader infers from the pipeline date. The read is best-effort: the
# run's job is to publish tags, and the version is a label on the trace, never a
# gate, so a CLI that cannot answer still publishes.
RIG_VERSION="unknown"
if version_out="$(./rig --version 2>&1)"; then
  parsed_version="$(printf '%s\n' "$version_out" | sed -nE 's/^version:[[:space:]]*//p' | head -n 1)"
  if [[ -n "$parsed_version" ]]; then
    RIG_VERSION="$parsed_version"
  fi
fi

# First line of the trace: which ref, which commit, dry-run or publish, the CLI
# and the ref shape this run will write. The dry-run exit sits several dozen
# lines into the log, so without this a green MR job and a real publish read the
# same at the top; without the version a shape refusal names a failure no reader
# can date.
echo "publish-agents ref=${CI_COMMIT_REF_NAME:-?} sha=${CI_COMMIT_SHA:-?} mode=$([[ -n "$DRY" ]] && echo dry-run || echo publish) started=$STARTED cli=$RIG_VERSION refs=$REF_SHAPE"
echo "budgets: update=${UPDATE_BUDGET}s build=${BUILD_BUDGET}s publish=${PUBLISH_BUDGET}s grace=${KILL_GRACE}s"

# One bounded `rig` call. Prints the step and its budget first, so the trace
# says what it was waiting for; on a trip prints a line naming the step and the
# budget and returns 124, which the caller reports as a budget rather than as a
# plain `rig` failure. `out`, when non-empty, keeps a copy of the call's output
# while still printing it: the layer-reuse lines live in `rig`'s stderr and only
# a kept copy can be read back. A path prefixed `silent:` keeps the copy without
# echoing it, so a failing dry run can replace the tool's missing-agent advice
# before any line of its build output reaches the trace.
bounded() { # budget label out cmd...
  local budget="$1" label="$2" out="$3" status=0
  shift 3
  echo "rig call: ${label} budget=${budget}s grace=${KILL_GRACE}s"
  if [[ "$out" == silent:* ]]; then
    timeout --kill-after="$KILL_GRACE" "$budget" "$@" >"${out#silent:}" 2>&1 || status=$?
  elif [[ -n "$out" ]]; then
    timeout --kill-after="$KILL_GRACE" "$budget" "$@" 2>&1 | tee "$out" || status=$?
  else
    timeout --kill-after="$KILL_GRACE" "$budget" "$@" || status=$?
  fi
  # 124 is the budget itself, 137 the KILL the grace sent after TERM was
  # ignored. Anything else is the call's own verdict and is passed through.
  if [[ $status -eq 124 || $status -eq 137 ]]; then
    echo "ERROR: ${label} exceeded its ${budget}s budget; killed after a ${KILL_GRACE}s grace"
    return 124
  fi
  return "$status"
}

export RIG_ROOT="${RIG_ROOT:-$PWD}"

if [[ "$KIND" == "layer" ]]; then
  echo "publish ${#TARGETS[@]} layer(s) by name: ${TARGETS[*]}"
else
  echo "publish ${#TARGETS[@]} roles by name: ${TARGETS[*]}"
fi

# The workspace update fetches the kit flake and can hang on the network just as
# a publish can, so it is bounded too: `set -e` ends the run on its trip, and the
# line above the exit names it.
echo "update workspace and agent flake inputs"
bounded "$UPDATE_BUDGET" "workspace update (kit input)" "" \
  ./rig workspace update --input kit --ref "$KIT_FLAKE"

# The layers that live in their product's repository, at that repository's main,
# as the kit's are. Only for a publish: the dry run builds the locked ones, so a
# merge request does not go red for a commit in a product. Together they get half
# an update's budget, which keeps every call and one repair inside the job's 2h.
if [[ -z "$DRY" ]]; then
  for input in hunt memory memory-services ask; do
    bounded "$((UPDATE_BUDGET / 8))" "workspace update ($input input)" "" \
      ./rig workspace update --input "$input"
  done
fi

# Node answers the dry run's failure decision and, in a publish, the tag
# read-back. It comes from the flake-locked nixpkgs the shell-executor jobs use,
# and it is never a gate on writing: when no Node can be resolved the dry run
# keeps the build's own output, and a publish still writes every tag. It is resolved
# before the dry-run branch so the decision helper can be asked there; the
# resolver is bounded so a cold store cannot sit ahead of the dry-run build.
NODE=""
if command -v nix >/dev/null 2>&1; then
  node_store="$(timeout --kill-after="$KILL_GRACE" "$UPDATE_BUDGET" \
    nix build --no-link --print-out-paths --inputs-from . nixpkgs#nodejs_26 2>/dev/null || true)"
  if [[ -n "$node_store" && -x "$node_store/bin/node" ]]; then
    NODE="$node_store/bin/node"
  fi
fi
if [[ -z "$NODE" ]] && command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
fi

CALL_OUTPUT="$(mktemp -d)"
trap 'rm -rf "$CALL_OUTPUT"' EXIT

# What a red dry run says is one decision, asked of a helper. The build's output never streams to the trace; the
# helper returns every line to print, including the kept output unchanged when
# nothing replaces it. A budget trip keeps its own line and is never asked.
dry_run_verdict() { # status out; prints the trace and returns the build's status
  local build_status="$1" out="$2"
  if [[ $build_status -eq 0 ]]; then
    cat "$out"
    return 0
  fi
  if [[ $build_status -eq 124 || $build_status -eq 137 ]]; then
    cat "$out"
    return "$build_status"
  fi
  if [[ -n "$NODE" && -f scripts/publish-dry-run.ts ]]; then
    local verdict_out="$CALL_OUTPUT/dry-run-verdict.txt"
    local verdict_err="$CALL_OUTPUT/dry-run-verdict.err"
    local helper_status=0
    "$NODE" --experimental-strip-types scripts/publish-dry-run.ts \
      --status "$build_status" --role "$DRY_ROLE" --output "$out" \
      --agents-dir agents --eval-budget "$BUILD_BUDGET" --kill-grace "$KILL_GRACE" \
      > "$verdict_out" 2> "$verdict_err" || helper_status=$?
    if [[ $helper_status -eq "$build_status" && ! -s "$verdict_err" ]]; then
      if [[ -s "$verdict_out" ]]; then
        cat "$verdict_out"
      fi
      return "$build_status"
    fi
  fi
  cat "$out"
  return "$build_status"
}

if [[ -n "$DRY" ]]; then
  echo "dry-run: role=${DRY_ROLE} attribute=.#rig.catalog.agents.\"${DRY_ROLE}\""
  dry_status=0
  dry_out="$CALL_OUTPUT/dry-run-build.log"
  bounded "$BUILD_BUDGET" "dry-run build agency-developer" "silent:${dry_out}" \
    ./rig agent build agency-developer --system "$SYSTEM" || dry_status=$?
  verdict_status=0
  dry_run_verdict "$dry_status" "$dry_out" || verdict_status=$?
  exit "$verdict_status"
fi

umask 077
cat > .env <<EOF
AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY_ID:?set AWS_ACCESS_KEY_ID in GitLab CI variables}
AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY:?set AWS_SECRET_ACCESS_KEY in GitLab CI variables}
AWS_REGION=${AWS_REGION:-garage}
AWS_DEFAULT_REGION=${AWS_DEFAULT_REGION:-${AWS_REGION:-garage}}
AWS_ENDPOINT_URL=${AWS_ENDPOINT_URL:-https://s3.slopkit.dev}
AWS_SESSION_TOKEN=${AWS_SESSION_TOKEN:-}
EOF

# The Rust `rig publish` resolves S3 credentials through SecretSpec; export the
# .env values so its env provider is configured.
set -a
. ./.env
set +a

# One bounded publish of every image and tag given to it. One call and not one
# per image: `rig` evaluates the workspace once per call, which is most of the
# work, and publishes the images of one call in parallel. The output is kept:
# which image was published, unchanged or failed is only in rig's own lines.
publish_images() { # label out rig-publish-args...
  local label="$1" out="$2"
  shift 2
  bounded "$PUBLISH_BUDGET" "$label" "$out" ./rig publish "$@" --system "$SYSTEM"
}

# The store path the CLI reported for an image whose `latest` it left alone, or
# nothing. The CLI names the tag when another tag of the same image was written:
# `rig: layer chromium: unchanged (…)`, `rig: agent agency-tester:latest:
# unchanged (…)`.
unchanged_store_path() { # kind image out
  sed -nE "s/^rig: $1 $2(:latest)?: unchanged \\(([^)]*)\\).*/\\2/; T; p; q" "$3"
}

# Say which browser layers this run reused, and which it wrote again. A run of
# roles that compose no browser layer has no line for them.
BROWSER_LAYERS=(agent-browser chromium)
REUSED_LAYERS=0
NOT_REUSED_LAYERS=()
report_layer_reuse() { # out
  local out="$1" layer path
  for layer in "${BROWSER_LAYERS[@]}"; do
    path="$(unchanged_store_path layer "$layer" "$out")"
    if [[ -n "$path" ]]; then
      echo "reused layer ${layer} (${path})"
      REUSED_LAYERS=$((REUSED_LAYERS + 1))
    elif grep -q "^rig: layer ${layer}:" "$out"; then
      echo "WARNING: browser layer ${layer} was not reused: this publish wrote a new copy"
      NOT_REUSED_LAYERS+=("$layer")
    fi
  done
}

free_space() {
  df -h . | awk 'NR==2 { print $4 }'
}

echo "disk free before publish: $(free_space)"
IMAGES=()
for target in "${TARGETS[@]}"; do
  IMAGES+=("$(target_image "$target")")
done

# Overlapping `main` pipelines all publish, and the lock they share does not
# order them: an older one can get it last. `latest` then belongs to the newer
# commit, so the older run writes its commit tag only. A commit has published
# when its tag is among the versions on an image's card.
#
# Prints that newer commit, or nothing. A failed fetch or an unreadable card
# also prints nothing on stdout: the run then writes both tags, because an image
# that stays unpublished is the worse of the two faults.
newer_published() {
  [[ -n "${CI_DEFAULT_BRANCH:-}" && "${CI_COMMIT_REF_NAME:-}" == "$CI_DEFAULT_BRANCH" ]] || return 0
  local newer image card commit
  if ! timeout --kill-after=5 60 git fetch --quiet origin "$CI_DEFAULT_BRANCH" ||
    ! newer="$(git rev-list HEAD..FETCH_HEAD)"; then
    echo "WARNING: cannot tell whether a newer commit has published; writing latest" >&2
    return 0
  fi
  [[ -n "$newer" ]] || return 0
  for image in "${IMAGES[@]}"; do
    if ! card="$(curl -fsSL --max-time 15 "${REGISTRY_URL}/${image#"$HOST"/}/tags/latest/card.json")"; then
      echo "WARNING: cannot read the latest card of ${image}" >&2
      continue
    fi
    for commit in $newer; do
      commit="${commit:0:8}" # CI_COMMIT_SHORT_SHA, the tag a commit publishes
      if grep -qE "\"tag\": *\"${commit}\"" <<<"$card"; then
        echo "$commit"
        return 0
      fi
    done
  done
}

TAGS=(latest "$TAG")
TAGS_LABEL="latest and ${TAG}"
NEWER="$(newer_published)"
if [[ -n "$NEWER" ]]; then
  echo "${NEWER} is newer than this commit and has published: leaving latest alone, writing ${TAG} only"
  TAGS=("$TAG")
  TAGS_LABEL="$TAG"
fi
TAG_ARGS=()
for tag in "${TAGS[@]}"; do
  TAG_ARGS+=(--tag "$tag")
done
PUBLISH_OUT="$CALL_OUTPUT/publish.log"
publish_status=0
publish_images "publish ${#TARGETS[@]} ${KIND}(s) as ${TAGS_LABEL}" "$PUBLISH_OUT" \
  "${IMAGES[@]}" "${TAG_ARGS[@]}" || publish_status=$?

# The CLI prints one `published <page of the image> …` line per image that has
# every tag, and goes on past an image that failed. A target without that line
# was not published, whatever the reason: its own failure, a refused ref, or a
# budget that ended the call first.
FAILED=()
PUBLISHED=0
# Targets this run found already published. The CLI read the remote card and
# printed `unchanged (<storePath>)`, which is the proof the read-back needs: the
# older tag is the same artifact, and the tag is deliberately not rewritten.
UNCHANGED_TARGETS=()
for target in "${TARGETS[@]}"; do
  image="$(target_image "$target")"
  name="${image##*/}"
  if grep -qE "^published [^ ]*/${KIND}s/${name}/" "$PUBLISH_OUT"; then
    PUBLISHED=$((PUBLISHED + 1))
  else
    echo "ERROR: publish failed for ${image}"
    FAILED+=("$target")
  fi
  if [[ -n "$(unchanged_store_path "$KIND" "$name" "$PUBLISH_OUT")" ]]; then
    UNCHANGED_TARGETS+=("$target")
  fi
done
# The reuse report is about the browser layers an *agent* composes; a layer
# publish is that layer.
if [[ "$KIND" == "agent" ]]; then
  report_layer_reuse "$PUBLISH_OUT"
fi
echo "disk free after publish: $(free_space)"

# Read the tags back even when a publish failed: the freshness check names the
# role whose tag is still old, and the publish failure names the role that went
# red, so one run's log carries both defects instead of the first hiding the
# second. A call that ended by itself without publishing anything, such as a ref
# the CLI refuses, reads nothing back: twenty-two `verdict=stale` lines would
# bury the CLI's reason. A call its budget ended may have written some tags, so
# that one is read back.
echo "read back ${HOST} tags against ${STARTED}"
TARGET_ARGS=()
if [[ "$KIND" == "layer" ]]; then
  for layer in "${TARGETS[@]}"; do
    TARGET_ARGS+=(--layer "$layer")
  done
else
  for role in "${TARGETS[@]}"; do
    TARGET_ARGS+=(--role "$role")
  done
fi
# A target the publish reported unchanged keeps its older tag on purpose, so the
# read-back must not call that stale.
UNCHANGED_ARGS=()
for name in "${UNCHANGED_TARGETS[@]}"; do
  UNCHANGED_ARGS+=(--unchanged "$name")
done
# The commit tag is immutable: on a retry of the same commit the registry holds
# the artifact the first attempt wrote, and its older timestamp is the same
# image, not a stale one. Only a genuine commit tag gets that reading — a
# RIG_TAG override is a moving tag like `latest`.
if [[ -n "${CI_COMMIT_SHORT_SHA:-}" && "$TAG" == "$CI_COMMIT_SHORT_SHA" ]]; then
  TAG_ARGS+=(--immutable-tag "$TAG")
fi
READ_BACK_NEEDED=1
if [[ $publish_status -ne 0 && $publish_status -ne 124 && $PUBLISHED -eq 0 ]]; then
  READ_BACK_NEEDED=0
fi
READ_BACK=0
FRESHNESS="ok"
FLEET="unknown"
FLEET_RED=0
REPAIR_FAILED=0
if [[ $READ_BACK_NEEDED -eq 0 ]]; then
  echo "read-back skipped: the publish ended before writing a tag"
  FRESHNESS="skipped"
  FLEET="skipped"
elif [[ -n "$NODE" ]]; then
  "$NODE" --experimental-strip-types scripts/assert-publish-freshness.ts \
    --host "$HOST" --started "$STARTED" "${TAG_ARGS[@]}" "${TARGET_ARGS[@]}" \
    "${UNCHANGED_ARGS[@]}" || READ_BACK=$?
else
  echo "ERROR: no Node to read the tags back; nix build nixpkgs#nodejs_26 or node on PATH"
  READ_BACK=1
fi
if [[ $READ_BACK -ne 0 ]]; then
  FRESHNESS="red"
fi

# Ask the one fleet question after the publish: every role's `latest` at the
# route `rig` pulls. The missing roles get one bounded agent-latest publish and
# one re-read, even inside a layer run; an unreadable role gets no repair and
# reds.
# The inventory module owns the read and the spelling, and emits a diagnostic
# line on stderr for every role that is not present. A run that skipped the
# read-back reads no fleet, and a host without Node cannot run the inventory:
# neither may claim the fleet is complete.
refresh_fleet() { # sets FLEET_TOKEN FLEET_MISSING FLEET_UNREADABLE
  local out status=0 parsed
  out="$("$NODE" --experimental-strip-types scripts/fleet-inventory.ts --host "$HOST")" || status=$?
  if [[ $status -ne 0 ]]; then
    echo "ERROR: fleet inventory failed (status ${status})"
    return "$status"
  fi
  parsed="$(printf '%s\n' "$out" | sed -nE 's/^fleet-inventory (fleet=[^ ]+) missing=([^ ]*) unreadable=([^ ]*)$/\1|\2|\3/p' | tail -n 1)"
  if [[ -z "$parsed" ]]; then
    echo "ERROR: fleet inventory printed no result line"
    return 1
  fi
  IFS='|' read -r FLEET_TOKEN FLEET_MISSING FLEET_UNREADABLE <<< "$parsed"
}
if [[ $READ_BACK_NEEDED -eq 0 || -z "$NODE" ]]; then
  : # skipped with the read-back, or no Node to run the inventory
elif ! refresh_fleet; then
  FLEET="unknown"
  FLEET_RED=1
else
  if [[ -n "$FLEET_MISSING" ]]; then
    IFS=',' read -r -a MISSING_ROLES <<< "$FLEET_MISSING"
    REPAIR_IMAGES=()
    for role in "${MISSING_ROLES[@]}"; do
      REPAIR_IMAGES+=("$(agent_image "$role")")
    done
    echo "fleet repair: publishing latest once for ${MISSING_ROLES[*]}"
    publish_images "repair latest of ${MISSING_ROLES[*]}" "" \
      "${REPAIR_IMAGES[@]}" --tag latest || REPAIR_FAILED=1
    if ! refresh_fleet; then
      FLEET="unknown"
      FLEET_RED=1
    fi
  fi
  if [[ $FLEET_RED -eq 0 && -n "${FLEET_TOKEN:-}" ]]; then
    FLEET="${FLEET_TOKEN#fleet=}"
    if [[ -n "$FLEET_MISSING" ]]; then
      echo "ERROR: fleet missing: ${FLEET_MISSING//,/ }"
      FLEET_RED=1
    fi
    if [[ -n "$FLEET_UNREADABLE" ]]; then
      echo "ERROR: fleet unreadable: ${FLEET_UNREADABLE//,/ }"
      FLEET_RED=1
    fi
  fi
fi

# The summary's count is named for what this run published: a layer run has no
# roles, and `roles=0` beside a successful layer publish would read as a skip.
COUNT_KEY="roles"
if [[ "$KIND" == "layer" ]]; then
  COUNT_KEY="layers"
fi

if [[ ${#FAILED[@]} -gt 0 ]]; then
  echo "ERROR: publish failed for ${KIND}s: ${FAILED[*]}"
fi
echo "publish-agents summary: ${COUNT_KEY}=${#TARGETS[@]} published=${PUBLISHED} failed=${#FAILED[@]} unchanged=${#UNCHANGED_TARGETS[@]} layers_reused=${REUSED_LAYERS} layers_not_reused=${#NOT_REUSED_LAYERS[@]} freshness=${FRESHNESS} fleet=${FLEET}"
if [[ $publish_status -ne 0 || ${#FAILED[@]} -gt 0 || $READ_BACK -ne 0 || $FLEET_RED -ne 0 || $REPAIR_FAILED -ne 0 ]]; then
  exit 1
fi
