# GitLab Agency Dockerfile for CI tasks
# This image contains Deno and the gitlab-agency scripts

FROM denoland/deno:alpine

# Install coreutils for full 'env' command support (BusyBox env lacks -S flag)
# Install bash and curl for opencode installation
RUN apk add --no-cache coreutils bash curl

# Install opencode (AI coding agent) and move to system PATH
# The installer puts it in a user-specific location, so we find and relocate it
RUN curl -fsSL https://opencode.ai/install | bash && \
    OPENCODE_BIN=$(find /root -name opencode -type f 2>/dev/null | head -1) && \
    if [ -n "$OPENCODE_BIN" ]; then \
        mv "$OPENCODE_BIN" /usr/local/bin/opencode; \
    else \
        echo "opencode binary not found"; exit 1; \
    fi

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
ENTRYPOINT ["deno", "run", "--allow-read", "--allow-write", "--allow-net", "--allow-env"]
CMD ["scripts/sync.ts"]