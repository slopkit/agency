# GitLab Agency Dockerfile for CI tasks
# Uses pre-built base image with opencode and glab
ARG BASE_IMAGE=registry.techtailors.net/dev-agency/gitlab-agency-base:latest
FROM ${BASE_IMAGE}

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

# Port for repo-clone-server (used for remote workspace mode)
EXPOSE 8080

ENTRYPOINT ["deno", "run", "--allow-read", "--allow-write", "--allow-net", "--allow-env", "--allow-run"]
CMD ["scripts/sync.ts"]