# Kit agent worker — Nix + devenv + Node poller for Flue sandboxes.
#
# Base: cachix devenv CI image (2.x, SecretSpec). Stale `ghcr.io/cachix/devenv:latest`
# is still 1.4 and rejects `secretspec:` in devenv.yaml.
# Sandbox Nix builds use a PVC-local file cache (`KIT_NIX_CACHE`), not Cachix.
FROM ghcr.io/cachix/devenv/devenv:main

USER root

# Root nix profile installs land in /root/.nix-profile; image PATH prefers devenv user.
ENV PATH="/root/.nix-profile/bin:/nix/var/nix/profiles/default/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# Node for the poller; git for ensureRepo / wiki clone. devenv is already present.
RUN nix profile install \
      nixpkgs#nodejs_26 \
      nixpkgs#git \
    && node -v \
    && git --version \
    && devenv version

WORKDIR /opt/agency

COPY package.json package-lock.json ./
# Keep @flue/cli (devDependency) so `npx flue` works inside devenv shells.
RUN npm ci

COPY src ./src
COPY agent-devenv ./agent-devenv
COPY db.ts ./db.ts

ENV KIT_AGENCY_ROOT=/opt/agency
ENV KIT_AGENT_SANDBOX_ROOT=/var/lib/kit-agent
ENV KIT_NIX_CACHE=/var/lib/kit-agent/nix-cache
ENV KIT_USE_DEVENV=1
ENV SECRETSPEC_PROVIDER=env
ENV NODE_ENV=production

# PVC is mounted here by deploy-worker.nix (fast-essential, 50Gi).
RUN mkdir -p /var/lib/kit-agent/nix-cache

COPY worker/kit-nix-post-build.sh /usr/local/bin/kit-nix-post-build
COPY worker/docker-entrypoint.sh /usr/local/bin/kit-agent-entrypoint
RUN chmod +x /usr/local/bin/kit-nix-post-build /usr/local/bin/kit-agent-entrypoint

ENTRYPOINT ["/usr/local/bin/kit-agent-entrypoint"]
CMD ["node", "--experimental-strip-types", "src/worker/main.ts"]
