# syntax=docker/dockerfile:1

# ---------- Stage 1: build the client ----------
FROM node:22-slim AS build
WORKDIR /app

# Manifests first so the dependency layer stays cached while sources change.
# All workspace manifests must be present for `npm ci` to validate the lockfile.
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN npm ci --no-audit --no-fund

COPY client ./client
RUN npm run build -w client

# ---------- Stage 2: runtime ----------
FROM node:22-slim AS runtime

ENV NODE_ENV=production \
    PORT=8080 \
    DB_PATH=/data/sillychat.db \
    UPLOAD_DIR=/data/uploads

WORKDIR /app

COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
# Production dependencies of the server workspace only. Skips devDependencies
# (vitest, supertest, @playwright/test) and client packages (vite, react, ...).
RUN npm ci --omit=dev --workspace=server --include-workspace-root=false --no-audit --no-fund \
 && npm cache clean --force

# server/package.json ("type": "module") must stay beside the sources so Node loads ESM.
COPY server/src ./server/src
COPY --from=build /app/client/dist ./client/dist

# Persistent data directory (SQLite DB + uploads). Platforms mount a volume here.
RUN mkdir -p /data/uploads && chown -R node:node /data

EXPOSE 8080

USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "--no-warnings", "server/src/index.js"]
