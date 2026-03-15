# GitLab Agency Dockerfile for CI tasks
# This image contains Deno and the gitlab-agency scripts

FROM denoland/deno:alpine

# Install coreutils for full 'env' command support (BusyBox env lacks -S flag)
# Install bash and curl for opencode installation
# Install libstdc++ (musl variant) for opencode C++ runtime
RUN apk add --no-cache coreutils bash curl libstdc++

# Install opencode (AI coding agent)
# The installer puts it in ~/.opencode/bin/opencode, then we move it to system PATH
# Skip version check as it needs CT libraries which may fail in build
RUN curl -fsSL https://opencode.ai/install | bash && \
    mv /root/.opencode/bin/opencode /usr/local/bin/opencode

WORKDIR /gitlab-agency

# Copy dependency files first
COPY deno.json ./

# Copy source files
COPY src/ ./src/
COPY scripts/ ./scripts/
COPY agents/ ./agents/
COPY templates/ ./templates/
COPY setup.ts ./

# Make scripts executable
RUN chmod +x scripts/*.ts setup.ts

# Cache all dependencies
RUN deno cache src/mod.ts scripts/*.ts setup.ts

# Set environment variable for gitlab-agency directory
ENV GITLAB_AGENCY_DIR=/gitlab-agency

# Default entrypoint
ENTRYPOINT ["deno", "run", "--allow-read", "--allow-write", "--allow-net", "--allow-env", "--allow-run"]
CMD ["scripts/sync.ts"]