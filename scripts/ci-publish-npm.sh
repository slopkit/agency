#!/usr/bin/env bash
# Publish @slopkit/agency to npmjs.org from the `npm-publish` CI job.
#
# Builds dist/npm (scripts/build-npm.ts) and publishes it, unless npmjs.org
# already has this version: then it says so and exits 0, so rerunning the job
# after a release is harmless. A release is a version bump in package.json
# merged to main, then a person starting the manual job.
#
# Reads: NPM_TOKEN (masked, protected project variable: an npm granular token
# with write access to @slopkit). The token never touches the repo's .npmrc,
# which maps @slopkit to the GitLab registry for installs.
set -euo pipefail

registry="https://registry.npmjs.org/"
name="$(node -p 'require("./package.json").name')"
version="$(node -p 'require("./package.json").version')"

if [ -z "${NPM_TOKEN:-}" ]; then
  echo "ERROR: NPM_TOKEN is not set; it is a protected variable, so this job runs only on main"
  exit 1
fi

if npm view "${name}@${version}" version --registry "$registry" >/dev/null 2>&1; then
  echo "${name}@${version} is already on npmjs.org; bump the version in package.json to release"
  exit 0
fi

node scripts/build-npm.ts dist/npm

userconfig="$(mktemp)"
trap 'rm -f "$userconfig"' EXIT
printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" > "$userconfig"
cd dist/npm
npm publish --userconfig "$userconfig" --registry "$registry" --access public
echo "published ${name}@${version} to npmjs.org"
