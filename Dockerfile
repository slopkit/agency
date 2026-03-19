# GitLab Agency Dockerfile for CI tasks
# Multi-stage build optimized for cache efficiency

# Stage 1: Build stage
FROM docker.io/denoland/deno:debian AS builder

# Install opencode (rarely changes, good for caching)
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && curl -fsSL https://opencode.ai/install | bash \
    && mv /root/.opencode/bin/opencode /tmp/opencode \
    && rm -rf /var/lib/apt/lists/* /root/.opencode

WORKDIR /gitlab-agency

# Copy dependency file first for better caching
COPY deno.json ./

# Cache deno dependencies (rebuilds only when deno.json changes)
RUN deno cache src/mod.ts scripts/*.ts setup.ts 2>/dev/null || true

# Copy source files (changes frequently)
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY agents/ ./agents/
COPY templates/ ./templates/
COPY setup.ts ./

RUN chmod +x scripts/*.ts setup.ts \
    && deno cache src/mod.ts scripts/*.ts setup.ts

# Stage 2: Runtime image
FROM docker.io/debian:bookworm-slim

# Install all runtime dependencies in single layer
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash git ca-certificates curl \
    && curl -fsSL https://gitlab.com/gitlab-org/cli/-/releases/v1.50.0/downloads/glab_1.50.0_linux_amd64.deb -o /tmp/glab.deb \
    && apt-get install -y --no-install-recommends /tmp/glab.deb \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/glab.deb

# Copy binaries and cached dependencies (all from builder)
COPY --from=builder /usr/bin/deno /usr/bin/deno
COPY --from=builder /tmp/opencode /usr/local/bin/opencode
COPY --from=builder /deno-dir /deno-dir

WORKDIR /gitlab-agency
COPY --from=builder /gitlab-agency ./

ENV GITLAB_AGENCY_DIR=/gitlab-agency

ENTRYPOINT ["deno", "run", "--allow-read", "--allow-write", "--allow-net", "--allow-env", "--allow-run"]
CMD ["scripts/sync.ts"]