FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY apps ./apps
COPY public ./public
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install --no-install-recommends -y ffmpeg gosu ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY apps ./apps
COPY radio ./radio
COPY fixtures ./fixtures
COPY public ./public
COPY scripts ./scripts
ENV NODE_ENV=production
ENTRYPOINT ["/bin/sh", "/app/scripts/render-entrypoint.sh"]
CMD ["node", "apps/api/server.mjs"]
