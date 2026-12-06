# syntax=docker/dockerfile:1

# ── Stage 1: build ──────────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app

# Install the standalone npm dependency graph exactly as committed. Dev
# dependencies are needed here by TypeScript, Prisma and tsx; the production
# stage copies the resulting modules and build output without re-resolving.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npx prisma generate --schema=./prisma/schema.prisma
# The type check and bundle need more than Node's default ~2 GB heap.
RUN NODE_OPTIONS=--max-old-space-size=4096 npm run build

# ── Stage 2: production ──────────────────────────────────────────────────────
FROM node:20-alpine AS production
ENV NODE_ENV=production
WORKDIR /app

# Order copies contain customer and address text in Indian languages. Noto is
# installed in the runtime image so PDFKit and Sharp never fall back to tofu
# boxes when a booking copy contains Unicode/Indic text.
RUN apk add --no-cache font-noto

# node_modules keeps tsx and the Prisma CLI: `prisma migrate deploy` is run as a
# one-off against this image.
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist         ./dist
COPY --from=builder --chown=node:node /app/prisma       ./prisma
COPY --from=builder --chown=node:node /app/scripts      ./scripts
COPY --from=builder --chown=node:node /app/package.json ./package.json

# Runtime write target, created here so the named volume mounted over it in
# docker-compose.prod.yml inherits this ownership.
#
# Docker seeds a named volume from the image path it covers — including its
# owner. Without this directory existing and owned by `node`, the volume would
# be created root-owned and the non-root process below could not write to it,
# which would surface as unlock-request PDFs and selfie blobs failing to save.
RUN mkdir -p var/hr-reports var/selfies && chown -R node:node var

# Run as a real user, not root. See apps/web/Dockerfile for why this matters.
USER node

EXPOSE 4000
CMD ["node", "dist/index.js"]
