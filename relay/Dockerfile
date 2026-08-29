FROM node:26-bookworm-slim

WORKDIR /app
COPY relay/server.ts ./server.ts

ENV PORT=8787
ENV NODE_ENV=production
EXPOSE 8787

USER node
CMD ["node", "--experimental-strip-types", "server.ts"]
