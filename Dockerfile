FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY examples ./examples
RUN npm ci
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4318 TAPEDECK_DB=/data/tapedeck.db TAPEDECK_WEB=/app/apps/web/dist
WORKDIR /app
COPY --from=build /app /app
RUN npm prune --omit=dev && mkdir -p /data && chown -R node:node /data
USER node
VOLUME /data
EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:4318/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/server/dist/bin.js"]
