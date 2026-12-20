# Production image for StoryFrame AI.
# FFmpeg and FFprobe are required for real MP4 master rendering and /api/health.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=8080
ENV HOSTNAME=0.0.0.0

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# `output: 'standalone'` bundles the server and the needed node_modules.
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

# Release step: apply Drizzle migrations before the server accepts traffic.
# The full drizzle-orm package is copied because the standalone tracer only
# keeps the query builder, not the node-postgres migrator entry point.
COPY --from=builder /app/node_modules/drizzle-orm ./node_modules/drizzle-orm
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/scripts/release-migrate.mjs ./scripts/release-migrate.mjs

EXPOSE 8080
CMD ["sh", "-c", "node scripts/release-migrate.mjs && node server.js"]
