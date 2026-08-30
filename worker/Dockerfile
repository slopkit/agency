# Kit agent worker — Node poller that claims Postgres queue jobs and runs Flue.
#
# LIMITATION: this image does not include Nix or devenv. Full sandbox wakes
# (devenv up + project imports + Nix binary cache) require either:
#   - running the worker on a nix/devenv host (e.g. discworld shell runner), or
#   - a future Nix-capable worker image.
# Queue claim, wipe, preflight, and npx flue still work when flue/deps are here.
FROM node:26-bookworm-slim

WORKDIR /opt/agency

COPY package.json package-lock.json ./
# Keep @flue/cli (devDependency) so `npx flue` works without a devenv shell.
RUN npm ci

COPY src ./src
COPY agent-devenv ./agent-devenv
COPY db.ts ./db.ts

ENV KIT_AGENCY_ROOT=/opt/agency
ENV KIT_AGENT_SANDBOX_ROOT=/var/lib/kit-agent
ENV NODE_ENV=production

# PVC is mounted here by deploy-worker.nix (fast-essential, 50Gi).
RUN mkdir -p /var/lib/kit-agent

# Root so the RWO PVC mount is writable without an fsGroup/initContainer.
CMD ["node", "--experimental-strip-types", "src/worker/main.ts"]
