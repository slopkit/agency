#!/usr/bin/env bash
# Wait until kit-relay /health is ok and reports a revision that contains this
# pipeline's commit — so we do not race an older Ready pod after deploy.
#
# Readiness is one decision, `relay_freshness`, with three answers and only the
# first passing:
#
#   fresh      the /health revision equals the expected one, or the forge proves
#              the expected one is an ancestor of it — a newer `main` commit
#              that contains this pipeline's commit, so the relay serves it
#   not fresh  an answer arrived and it names another revision (older,
#              unrelated, another branch)
#   no answer  the relay is not healthy, or the forge could not be asked
#
# Ancestry is asked of the forge (`GET …/repository/merge_base`) with the token
# and project this job already holds, because CI clones are shallow: the served
# commit is usually absent locally, and a depth guess would fail exactly like
# the race this tolerates. The forge is asked at most once per attempt and only
# when the served revision differs — an equal answer makes no request. The read
# is bounded by `--max-time`, and a refused, rate-limited, failing, timed-out,
# or credential-less answer is *not* fresh: the loop keeps waiting, so no
# failure of the new read can turn a broken relay green.
#
# The attempt cycle keeps its length: the wait sleeps only what is left of the
# retry spacing once the attempt's own reads are done, so a black-holed API
# cannot turn the five-minute budget into a longer one. A read that alone
# outlasts the spacing is the only way an attempt takes longer.
#
# RELAY_STRICT_SHA=1 restores exact-equality readiness, for a relay whose only
# meaningful answer is the exact deployed revision.
#
# Usage:
#   RELAY_BASE=https://relay.slopkit.dev ./scripts/wait-relay-ready.sh
#   # or with KIT_WEBHOOK_URL ending in /hooks/gitlab
#
# Sourced, this file defines the decision and runs nothing, which is how
# wait-relay-ready.test.ts exercises it without a relay; executed, it waits.
set -euo pipefail

RELAY_BASE="${RELAY_BASE:-}"
if [ -z "$RELAY_BASE" ] && [ -n "${KIT_WEBHOOK_URL:-}" ]; then
  RELAY_BASE="${KIT_WEBHOOK_URL%/hooks/gitlab}"
fi

WANT_SHA="${RELAY_EXPECT_SHA:-${CI_COMMIT_SHA:-}}"
# Up to ~5 minutes: image pull + rollout while old replica still serves /health.
# Whole seconds; the retry spacing is what the attempt cycle is measured in.
ATTEMPTS="${RELAY_READY_ATTEMPTS:-50}"
SLEEP_S="${RELAY_READY_SLEEP_S:-6}"
STRICT_SHA="${RELAY_STRICT_SHA:-0}"

# The forge read: API base, project, and the job's token, read once here so the
# decision procedure has no hidden inputs. `GITLAB_TOKEN` arrives from the
# group in CI; `GITLAB_GROUP_ACCESS_TOKEN` is the name a hand run may hold.
FORGE_API="${CI_API_V4_URL:-}"
if [ -z "$FORGE_API" ] && [ -n "${GITLAB_HOST:-}" ]; then
  FORGE_API="https://${GITLAB_HOST}/api/v4"
fi
FORGE_PROJECT="${CI_PROJECT_ID:-}"
if [ -z "$FORGE_PROJECT" ] && [ -n "${CI_PROJECT_PATH:-}" ]; then
  FORGE_PROJECT="${CI_PROJECT_PATH//\//%2F}"
fi
FORGE_TOKEN="${GITLAB_TOKEN:-${GITLAB_GROUP_ACCESS_TOKEN:-}}"
FORGE_TIMEOUT_S=5

forge_configured() {
  [ -n "$FORGE_API" ] && [ -n "$FORGE_PROJECT" ] && [ -n "$FORGE_TOKEN" ]
}

# forge_ancestry <served revision>
# Prints, and always returns 0 — "could not ask" is a verdict, not an error:
#   ancestor <merge base>   the expected revision is contained in <served>
#   different <merge base>  it is not
#   no-answer <reason>      the forge could not be asked; the reason says why
forge_ancestry() {
  local served="$1"
  local route="${FORGE_API}/projects/${FORGE_PROJECT}/repository/merge_base"
  local url="${route}?refs[]=${WANT_SHA}&refs[]=${served}"
  local answer="" rc=0 status body base
  # The header goes through a config stream so the token never lands in curl's
  # argv, where anything else in the pod could read it from /proc.
  answer="$(curl -sS --max-time "$FORGE_TIMEOUT_S" -w '\n%{http_code}' \
    --config <(printf 'header = "PRIVATE-TOKEN: %s"\n' "$FORGE_TOKEN") \
    "$url" 2>/dev/null)" || rc=$?
  if [ "$rc" -eq 28 ]; then
    printf 'no-answer forge-timeout\n'
    return 0
  fi
  if [ "$rc" -ne 0 ]; then
    printf 'no-answer forge-unreachable\n'
    return 0
  fi
  status="${answer##*$'\n'}"
  body="${answer%$'\n'*}"
  if [ -z "$status" ] || [ "$status" = "000" ]; then
    printf 'no-answer forge-unreachable\n'
    return 0
  fi
  if [ "$status" != "200" ]; then
    printf 'no-answer forge-http-%s\n' "$status"
    return 0
  fi
  # A merge-base answer starts with its own `id`; anchoring to the head of the
  # body keeps a `"id":"…"` inside the commit's title or message from being
  # mistaken for it. No `head` on this pipeline: a pipe closed early under
  # `pipefail` would end the gate instead of the loop.
  base="$(printf '%s' "$body" | sed -n 's/^{"id":"\([0-9a-fA-F]\{7,\}\)".*/\1/p')"
  base="${base%%$'\n'*}"
  if [ -z "$base" ]; then
    printf 'no-answer forge-no-id\n'
    return 0
  fi
  # An abbreviated expected revision still names the same commit.
  if [ "$base" = "$WANT_SHA" ] || [ "${base#"$WANT_SHA"}" != "$base" ]; then
    printf 'ancestor %s\n' "$base"
  else
    printf 'different %s\n' "$base"
  fi
}

# relay_freshness <health body>
# Prints "<verdict> <reason>": fresh equal | fresh ahead <merge base> |
# not-fresh <reason> | no-answer <reason>. Always returns 0; the caller decides.
relay_freshness() {
  local body="$1" served decision
  # The relay's healthy answer starts with `ok`; a substring test keeps the
  # meaning this gate has always had, without a pipeline that could be cut short.
  case "$body" in
    *ok*) ;;
    *)
      printf 'no-answer relay\n'
      return 0
      ;;
  esac
  served="${body##* }"
  if [ -z "$WANT_SHA" ] || [ "$served" = "$WANT_SHA" ] \
    || [ "${served#"$WANT_SHA"}" != "$served" ]; then
    printf 'fresh equal\n'
    return 0
  fi
  if [ "$STRICT_SHA" = "1" ]; then
    printf 'not-fresh strict\n'
    return 0
  fi
  # Something that is not a commit id cannot be an ancestor of one, and is not
  # worth a forge request.
  case "$served" in
    *[!0-9a-fA-F]*)
      printf 'not-fresh not-a-revision\n'
      return 0
      ;;
  esac
  if ! forge_configured; then
    printf 'no-answer forge-not-configured\n'
    return 0
  fi
  decision="$(forge_ancestry "$served")"
  case "$decision" in
    ancestor*) printf 'fresh ahead %s\n' "${decision#ancestor }" ;;
    different*) printf 'not-fresh different\n' ;;
    *) printf '%s\n' "$decision" ;;
  esac
}

# forge_reason_text <reason> — the attempt line's words for a forge failure, so
# "refused" and "genuinely behind" are not indistinguishable in the log.
forge_reason_text() {
  case "$1" in
    forge-timeout) printf 'the forge timed out' ;;
    forge-unreachable) printf 'the forge was unreachable' ;;
    forge-no-id) printf 'the forge answered without a merge base' ;;
    forge-http-*) printf 'the forge answered %s' "${1#forge-http-}" ;;
    *) printf 'ancestry unknown (%s)' "$1" ;;
  esac
}

# spacing_after <spent microseconds> — what is left of one retry spacing, as a
# number `sleep` takes. Whole-second spacings are measured in milliseconds so
# the cycle keeps its length; a fractional one is used as given.
spacing_after() {
  case "$SLEEP_S" in
    *[!0-9]*)
      printf '%s' "$SLEEP_S"
      return 0
      ;;
  esac
  local left_ms=$(( 10#$SLEEP_S * 1000 - $1 / 1000 ))
  if [ "$left_ms" -lt 0 ]; then
    left_ms=0
  fi
  printf '%d.%03d' $(( left_ms / 1000 )) $(( left_ms % 1000 ))
}

main() {
  if [ -z "$RELAY_BASE" ]; then
    echo "ERROR: set RELAY_BASE or KIT_WEBHOOK_URL" >&2
    exit 1
  fi

  echo "waiting for relay at ${RELAY_BASE}" \
    "${WANT_SHA:+(commit ${WANT_SHA})}"

  # Without CI credentials there is nothing to ask. Say so once, then behave as
  # this gate always has rather than calling the relay wrong for being ahead.
  if [ -n "$WANT_SHA" ] && [ "$STRICT_SHA" != "1" ] && ! forge_configured; then
    echo "ancestry cannot be checked here (no CI project, token, or API base):" \
      "a newer revision reads as a wrong one"
  fi

  # The loop breaks only on a fresh answer; the end of the wait below says what
  # that answer meant, and every other way the loop ends is "not ready".
  local i body decision="" verdict reason started spent_us
  for i in $(seq 1 "$ATTEMPTS"); do
    started="${EPOCHREALTIME:-}"
    body="$(curl -fsS "${RELAY_BASE}/health" 2>/dev/null || true)"
    decision="$(relay_freshness "$body")"
    verdict="${decision%% *}"
    reason="${decision#* }"
    if [ "$verdict" = "fresh" ]; then
      break
    fi
    # A revision that is not fresh, or an ancestry read this run cannot make:
    # both keep the line this gate has always printed.
    if [ "$verdict" = "not-fresh" ] || [ "$reason" = "forge-not-configured" ]; then
      echo "relay healthy but wrong revision (got: ${body})… ($i/${ATTEMPTS})"
    elif [ "$reason" = "relay" ]; then
      echo "waiting for relay… ($i/${ATTEMPTS})"
    else
      echo "relay revision unverifiable (got: ${body}," \
        "$(forge_reason_text "$reason"))… ($i/${ATTEMPTS})"
    fi
    spent_us=0
    if [ -n "$started" ]; then
      spent_us=$(( ${EPOCHREALTIME/[.,]/} - ${started/[.,]/} ))
    fi
    sleep "$(spacing_after "$spent_us")"
  done

  case "$decision" in
    "fresh equal")
      echo "relay ready: ${body}"
      exit 0
      ;;
    "fresh ahead "*)
      echo "relay ready: ${body} (relay is serving a newer main commit than" \
        "expected ${WANT_SHA}; forge merge base ${decision#fresh ahead })"
      exit 0
      ;;
  esac

  echo "ERROR: relay not ready at ${RELAY_BASE}" \
    "${WANT_SHA:+(expected commit ${WANT_SHA})}" >&2
  curl -fsS "${RELAY_BASE}/health" >&2 || true
  exit 1
}

if [ "${BASH_SOURCE[0]:-}" = "$0" ]; then
  main "$@"
fi
