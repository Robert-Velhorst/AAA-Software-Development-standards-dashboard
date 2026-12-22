FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/schema/package.json ./packages/schema/
COPY packages/cli/package.json ./packages/cli/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN npm ci --ignore-scripts

COPY tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts

RUN npm run build

FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV AAA_ENV=production
ENV AAA_HOST=0.0.0.0
ENV AAA_PORT=8080

RUN groupadd --gid 10001 appuser \
  && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin appuser \
  && mkdir -p /data /config \
  && chown -R 10001:10001 /data /config /app

COPY package.json package-lock.json ./
COPY packages/schema/package.json ./packages/schema/
COPY packages/cli/package.json ./packages/cli/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

RUN npm ci --omit=dev --ignore-scripts \
  && node -e "const DB=require('better-sqlite3'); const db=new DB(':memory:'); if(db.prepare('SELECT 1 AS ok').get().ok!==1) process.exit(1); db.close();" \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --from=builder --chown=10001:10001 /app/packages/schema/dist ./packages/schema/dist
COPY --from=builder --chown=10001:10001 /app/packages/schema/rules ./packages/schema/rules
COPY --from=builder --chown=10001:10001 /app/packages/cli/dist ./packages/cli/dist
COPY --from=builder --chown=10001:10001 /app/apps/server/dist ./apps/server/dist
COPY --from=builder --chown=10001:10001 /app/apps/web/dist ./apps/web/dist

USER 10001:10001
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/server/dist/index.js"]
