FROM node:26-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
# Production deps only — needs `pg` for queue enqueue.
RUN npm ci --omit=dev

COPY relay/server.ts ./relay/server.ts
COPY src ./src

ENV PORT=8787
ENV NODE_ENV=production
EXPOSE 8787

USER node
CMD ["node", "--experimental-strip-types", "relay/server.ts"]
