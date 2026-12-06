# syntax=docker/dockerfile:1

# ── Stage 1: build ──────────────────────────────────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app

# Install the standalone npm dependency graph exactly as committed. A peer or
# lockfile mismatch must fail the image build instead of silently producing a
# different production dependency tree.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .

# NEXT_PUBLIC_* vars are baked into the bundle at build time
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL

# The type check and bundle need more than Node's default ~2 GB heap.
RUN NODE_OPTIONS=--max-old-space-size=4096 npm run build

# ── Stage 2: production ──────────────────────────────────────────────────────
FROM node:20-alpine AS production
ENV NODE_ENV=production PORT=3000
WORKDIR /app

# Standalone output bundles its own node_modules — no separate copy needed.
# Owned by `node` so the runtime user can read them; the image stays otherwise
# unwritable, which is the point of `read_only` in the compose file.
COPY --from=builder --chown=node:node /app/public           ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static     ./.next/static

# Run as a real user, not root.
#
# There was no USER line, so this container ran as root — which is why a
# compromise became persistent code execution: the intruder could write
# `/tmp/.kworkerd` and execute it. `node:20-alpine` already ships an
# unprivileged `node` user (uid 1000), so there is nothing to create.
#
# The app needs no runtime writes: it uses no `next/image` optimiser and no ISR,
# so nothing touches `.next/cache`. That is what makes `read_only: true` safe
# here, and it should be re-checked if either is ever introduced.
USER node

EXPOSE 3000
CMD ["node", "server.js"]
