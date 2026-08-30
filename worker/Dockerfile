# Kit agent worker — Nix + devenv + Node poller for Flue sandboxes.
#
# Base image ships devenv; we add Node 26 + git via nix profile so the worker
# binary and `devenv shell` keep-alives both work. Set CACHIX_AUTH_TOKEN (and
# optional CACHIX_CACHE) in the pod Secret so sandbox builds substitute.
FROM ghcr.io/cachix/devenv:latest

USER root

# Node for the poller; git for ensureRepo / wiki clone. devenv is already present.
RUN nix profile install \
      nixpkgs#nodejs_26 \
      nixpkgs#git \
      nixpkgs#cachix \
    && node -v \
    && git --version \
    && command -v devenv

WORKDIR /opt/agency

COPY package.json package-lock.json ./
# Keep @flue/cli (devDependency) so `npx flue` works inside devenv shells.
RUN npm ci

COPY src ./src
COPY agent-devenv ./agent-devenv
COPY db.ts ./db.ts

ENV KIT_AGENCY_ROOT=/opt/agency
ENV KIT_AGENT_SANDBOX_ROOT=/var/lib/kit-agent
ENV KIT_USE_DEVENV=1
ENV NODE_ENV=production
# Cachix: Push/K8s injects CACHIX_AUTH_TOKEN when present; empty is fine locally.
ENV CACHIX_AUTH_TOKEN=""
ENV CACHIX_CACHE=""

# PVC is mounted here by deploy-worker.nix (fast-essential, 50Gi).
RUN mkdir -p /var/lib/kit-agent

# Optional: configure cachix when token is present at container start.
COPY worker/docker-entrypoint.sh /usr/local/bin/kit-agent-entrypoint
RUN chmod +x /usr/local/bin/kit-agent-entrypoint

ENTRYPOINT ["/usr/local/bin/kit-agent-entrypoint"]
CMD ["node", "--experimental-strip-types", "src/worker/main.ts"]
