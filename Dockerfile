# GitLab Agency Dockerfile for CI tasks
FROM docker.io/denoland/deno:debian

# Install all dependencies in single layer
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash git ca-certificates curl \
    && curl -fsSL https://gitlab.com/gitlab-org/cli/-/releases/v1.50.0/downloads/glab_1.50.0_linux_amd64.deb -o /tmp/glab.deb \
    && apt-get install -y --no-install-recommends /tmp/glab.deb \
    && curl -fsSL https://opencode.ai/install | bash \
    && mv /root/.opencode/bin/opencode /usr/local/bin/opencode \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/glab.deb /root/.opencode

WORKDIR /gitlab-agency

COPY deno.json ./
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY agents/ ./agents/
COPY templates/ ./templates/
COPY setup.ts ./

RUN chmod +x scripts/*.ts setup.ts \
    && deno cache src/mod.ts scripts/*.ts setup.ts

ENV GITLAB_AGENCY_DIR=/gitlab-agency

ENTRYPOINT ["deno", "run", "--allow-read", "--allow-write", "--allow-net", "--allow-env", "--allow-run"]
CMD ["scripts/sync.ts"]