# GitLab Agency Dockerfile for CI tasks
# This image contains Deno and the gitlab-agency scripts

FROM denoland/deno:alpine

# Install coreutils for full 'env' command support (BusyBox env lacks -S flag)
# Install bash and curl for opencode installation
RUN apk add --no-cache coreutils bash curl

# Install opencode (AI coding agent)
RUN curl -fsSL https://opencode.ai/install | bash

# Add opencode to PATH (installed in /root/.local/bin by the installer)
ENV PATH="/root/.local/bin:${PATH}"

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