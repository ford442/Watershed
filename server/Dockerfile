# syntax=docker/dockerfile:1
# The Ghost League's verification service (docs/reference/LEAGUE_SERVICE.md). Built from the
# repository root, because the verifier is this checkout's own sim:
#
#   docker build -f server/Dockerfile -t watershed-league .
#
# Keep /data on a volume: it holds the builds still in their grace window and, unless
# LEAGUE_BLOBS=supabase, the runs and ghosts.

FROM node:22-bookworm-slim AS build
ENV PUPPETEER_SKIP_DOWNLOAD=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm league:build
# What the service itself needs: its two dependencies, not the game's.
WORKDIR /app
RUN cp /repo/package.json /repo/pnpm-lock.yaml /repo/pnpm-workspace.yaml . \
  && mkdir -p server src/formats src/systems/runRecord \
  && cp -r /repo/server/package.json /repo/server/src /repo/server/migrations /repo/server/builds server/ \
  && cp /repo/src/formats/run.validate.ts src/formats/ \
  && cp /repo/src/systems/runRecord/leagueContract.ts src/systems/runRecord/ \
  && pnpm install --prod --frozen-lockfile --ignore-scripts --filter @watershed/league

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 LEAGUE_DATA_DIR=/data LEAGUE_SHIPPED_BUILDS=/app/server/builds
COPY --from=build --chown=root:root /app /app
RUN mkdir -p /data && chown node:node /data
VOLUME /data
WORKDIR /app
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/src/main.ts"]
