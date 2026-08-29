FROM node:26-bookworm-slim

WORKDIR /app
# server.ts imports ../src/agents/identities.ts (and labels).
COPY relay/server.ts ./relay/server.ts
COPY src/agents/identities.ts ./src/agents/identities.ts
COPY src/gitlab/labels.ts ./src/gitlab/labels.ts
# Avatars are not needed at runtime in the relay.
RUN mkdir -p src/identities/avatars && touch src/identities/avatars/.keep

ENV PORT=8787
ENV NODE_ENV=production
EXPOSE 8787

USER node
CMD ["node", "--experimental-strip-types", "relay/server.ts"]
