# Veqi's own service (src/veqi/service): build from the repository root with
#   docker build -f deploy/veqi/Dockerfile -t veqi .
# and run with the environment listed in src/veqi/service/app.ts (PORT, default 8080).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY scripts/build-veqi-service.mjs scripts/
COPY src/veqi src/veqi
RUN node scripts/build-veqi-service.mjs

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=build /app/dist-veqi ./dist-veqi
USER node
EXPOSE 8080
CMD ["node", "dist-veqi/server.mjs"]
