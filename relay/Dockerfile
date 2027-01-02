FROM node:26-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev \
  && npm install --omit=dev --no-save @slopkit/runtime-client@latest

COPY relay/server.ts relay/env-deps.ts relay/dispatch.ts \
  relay/observability.ts relay/web.ts relay/operator-api.ts \
  relay/event-log.ts relay/prompts.ts relay/wake-silence.ts \
  relay/session-lifecycle.ts relay/http-body.ts relay/redrive.ts relay/webhook-refusal.ts \
  relay/reply.ts relay/runtime-wait.ts relay/webhook.ts \
  relay/ttl-cache.ts relay/connection-handlers.ts relay/dispatch-intents.ts \
  relay/shutdown.ts ./relay/
COPY relay/agent-dispatch ./relay/agent-dispatch/
COPY relay/routes ./relay/routes/
COPY relay/console ./relay/console/
COPY relay/ui ./relay/ui/
COPY src ./src

ENV PORT=8787
ENV NODE_ENV=production
EXPOSE 8787

USER node
CMD ["node", "--experimental-strip-types", "relay/server.ts"]
