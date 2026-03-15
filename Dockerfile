# GitLab Agency Dockerfile for CI tasks
# Multi-stage build for minimal final image

# Stage 1: Build stage for downloading opencode and caching deno deps
FROM docker.io/denoland/deno:debian AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    && curl -fsSL https://opencode.ai/install | bash \
    && mv /root/.opencode/bin/opencode /tmp/opencode \
    && rm -rf /var/lib/apt/lists/* /root/.opencode

WORKDIR /gitlab-agency
COPY deno.json ./
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY agents/ ./agents/
COPY templates/ ./templates/
COPY setup.ts ./
RUN chmod +x scripts/*.ts setup.ts \
    && deno cache src/mod.ts scripts/*.ts setup.ts

# Stage 2: Minimal runtime image
FROM docker.io/debian:bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    git \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* \
    && curl -fsSL https://gitlab.com/gitlab-org/cli/-/releases/v1.50.0/downloads/glab_1.50.0_linux_amd64.deb -o /tmp/glab.deb \
    && apt-get install -y --no-install-recommends /tmp/glab.deb \
    && rm /tmp/glab.deb

# Copy deno binary
COPY --from=builder /usr/bin/deno /usr/bin/deno

# Copy opencode binary
COPY --from=builder /tmp/opencode /usr/local/bin/opencode

# Copy deno cache (DENO_DIR is /deno-dir/ in deno image)
COPY --from=builder /deno-dir /deno-dir

WORKDIR /gitlab-agency
COPY --from=builder /gitlab-agency ./

ENV GITLAB_AGENCY_DIR=/gitlab-agency

ENTRYPOINT ["deno", "run", "--allow-read", "--allow-write", "--allow-net", "--allow-env", "--allow-run"]
CMD ["scripts/sync.ts"]