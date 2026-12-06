> **Out of date.** This describes the earlier PharmaRep OS install that shared a
> server with other apps. Neusaat Avenza is deployed with [DEPLOY.md](../DEPLOY.md)
> on its own server; follow that instead.

# PharmaRep OS — Deployment Guide (Docker)

Complete, self-contained instructions for deploying PharmaRep OS as Docker
containers. This guide is independent of the product/user documentation — for the
functional walkthrough see [USER_GUIDE.md](USER_GUIDE.md).

PharmaRep OS ships **two services** (API + Web) plus object storage (MinIO), and
depends on **PostgreSQL** and **Redis**. You can either reuse existing
Postgres/Redis/MinIO containers (recommended for a shared VPS) or run everything
in one fully self-contained stack.

---

## 1. Architecture

```
Internet
   │  HTTPS (TLS terminated by reverse proxy)
   ▼
Reverse proxy (Caddy or Nginx)
   ├── sales.<domain>      → web   (host 127.0.0.1:3100 → container :3000)
   └── api.sales.<domain>  → api   (host 127.0.0.1:4100 → container :4000)

Docker stack (docker-compose.prod.yml) — rebuilt/restarted on every deploy
   ├── web      Next.js 15 standalone server          (:3000)
   └── api      Fastify 5 + Prisma                      (:4000)
        │
        └── depends on (external, long-lived, managed outside this repo):
            ├── postgres   PostgreSQL 16      /opt/infrastructure/postgres/
            ├── redis      Redis 7            /opt/infrastructure/redis/
            └── minio      Object storage     /opt/infrastructure/minio/
```

- **Stateful data** lives in Postgres (relational), Redis (queues/cache), and
  MinIO (files — selfies, report PDFs, uploads).
- Stateful services are intentionally **outside** `docker-compose.prod.yml` so
  app deploys (`docker compose -f docker-compose.prod.yml up -d --build`, etc.)
  never restart them. Postgres/Redis/MinIO each run as their own independent
  compose stack on the host — e.g. `/opt/infrastructure/<service>/docker-compose.yml`
  — started once and left running, and are reached from `api`/`web` over the
  external `shared-net` network by hostname (`postgres`, `redis`, `minio`).
  This repo never creates, builds, or restarts them.
- The reverse proxy is the **only** component exposed publicly. API and Web bind
  to `127.0.0.1` on the host.

---

## 2. Prerequisites

- Linux host (Ubuntu 22.04/24.04 recommended) with:
  - **Docker Engine** + **Docker Compose v2** (`docker compose`, not `docker-compose`)
  - A reverse proxy: **Caddy** (auto-TLS, recommended) or **Nginx + certbot**
- DNS A records pointing at the host:
  - `sales.<yourdomain>` → host IP (web dashboard)
  - `api.sales.<yourdomain>` → host IP (API)
- Outbound internet for the first image build (npm + base images).
- At least 2 vCPU / 4 GB RAM for a comfortable single-tenant deployment.

---

## 3. Choose your topology

### Option A — Reuse existing Postgres + Redis + MinIO (shared VPS, recommended)

Use this if the host already runs `postgres`, `redis`, and `minio` containers
on a shared Docker network — e.g. each as its own standalone stack under
`/opt/infrastructure/<service>/docker-compose.yml` (see §7 if you need to
stand one up from scratch). `docker-compose.prod.yml` is built for this: it
does **not** create Postgres/Redis/MinIO, only `api`/`web`, and joins the
datastores via an external network. This means the datastores are never
rebuilt or restarted when you redeploy the app — only `api`/`web` roll.

Confirm the shared network name:

```bash
docker inspect postgres \
  --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}'
```

Set that value as `SHARED_NETWORK_NAME` in `.env`.

### Option B — Fully self-contained stack

Use this for a clean host with nothing else running. Add bundled Postgres +
Redis + MinIO services (see
[Appendix A](#appendix-a--self-contained-compose-override)) and point
`DATABASE_URL`/`REDIS_URL`/`STORAGE_ENDPOINT` at those service names.

---

## 4. Configure environment

Create the env file at the repo root:

```bash
git clone <repo-url> /srv/pharmarep
cd /srv/pharmarep
cp .env.production.example .env   # if present; otherwise create .env from §4.1
nano .env
```

### 4.1 Environment variables

**Required**

| Variable | Example / note |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `postgresql://pharmarep_user:PASS@postgres:5432/pharmarep?schema=public` |
| `REDIS_URL` | `redis://redis:6379/2` (DB index isolates from other apps) |
| `JWT_SECRET` | Long random string (≥ 32 chars). **Never reuse the dev default.** |
| `NEXT_PUBLIC_API_URL` | `https://api.sales.<yourdomain>` (baked into web at build) |
| `WEB_URL` | `https://sales.<yourdomain>` (used in emails / reset links) |
| `CORS_ORIGINS` | `https://sales.<yourdomain>` (comma-separated allow-list) |
| `SHARED_NETWORK_NAME` | Option A only — external Docker network name |

**Object storage (MinIO)**

Each accepts a `STORAGE_*` name **or** its `S3_*` alias — `S3_ENDPOINT`,
`S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `S3_BUCKET`, `S3_FORCE_PATH`,
`S3_PUBLIC_URL` all work. Set one form or the other; `STORAGE_*` wins if both
are present.

| Variable | Note |
|---|---|
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | MinIO admin credentials (used by the MinIO container itself, not read by the API) |
| `STORAGE_ENDPOINT` | **Required.** Storage host *as reachable from the API container* — `http://minio:9000` internally, or a public S3 domain. Must not be `localhost`: that resolves to the API container itself and every upload fails with `ECONNREFUSED 127.0.0.1:9000`. The API refuses to start in production if unset or loopback. |
| `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` | **Required.** The API refuses to start in production if unset, rather than silently trying the `minioadmin` default. |
| `STORAGE_PUBLIC_URL` | Base used to build stored asset URLs (brand icon, product images, avatars). Point it at this API's files route — `https://api.<yourdomain>/api/v1/files` — unless the bucket allows anonymous reads on those prefixes, in which case the storage domain works too. |
| `STORAGE_BUCKET` | e.g. `pharmarep` |
| `STORAGE_FORCE_PATH` | `true` for MinIO |
| `STORAGE_REGION` | `us-east-1` (default) |

> **How files move.** MinIO is reachable only on the internal Docker network,
> so nothing is ever uploaded or downloaded by the browser directly. Uploads
> are POSTed to the API as multipart and written server-side; downloads are
> streamed back through the API. Public assets (branding, product images,
> avatars) are served unauthenticated from `GET /api/v1/files/*`; private ones
> (receipts, learning material, detailing assets) stream from their own
> auth-gated routes.

**Auth / tokens**

| Variable | Default |
|---|---|
| `ACCESS_TOKEN_TTL` | `15m` |
| `REFRESH_TOKEN_TTL_DAYS` | `7` |
| `JWT_ALG` | `HS256` (default). Use `RS256` with `JWT_PRIVATE_KEY_PATH`/`JWT_PUBLIC_KEY_PATH` for asymmetric keys |

**Branding / tenant**

| Variable | Note |
|---|---|
| `PRIMARY_TENANT_SLUG` | Slug of the tenant whose branding shows on the login page |

**Email (SMTP — optional but needed for password reset/notifications)**

| Variable | Note |
|---|---|
| `SMTP_HOST` / `SMTP_PORT` | e.g. `587` |
| `SMTP_SECURE` | `true` for port 465 |
| `SMTP_USER` / `SMTP_PASS` | Mailbox credentials |
| `SMTP_FROM` | `noreply@<yourdomain>` |

**Observability & ops (optional)**

| Variable | Note |
|---|---|
| `SENTRY_DSN` | Enables error tracking |
| `SENTRY_TRACES_SAMPLE_RATE` | `0.1` |
| `APP_RELEASE` | Release tag for Sentry |
| `LOG_LEVEL` | `info` |
| `ENABLE_DOCS` | `true` to expose API docs in production |
| `BULL_BOARD_TOKEN` | Protects the BullMQ dashboard if enabled |

**Integrations (optional)**

| Variable | Note |
|---|---|
| `WHATSAPP_VERIFY_TOKEN` / `WHATSAPP_APP_SECRET` / `WHATSAPP_ENC_KEY` | WhatsApp webhook |
| `ENCRYPTION_KEY` | Fallback encryption key for stored secrets |
| `SELFIE_ENCRYPTION_KEY` | Encrypts stored selfie images |

**Seed (one-off, used only when seeding starter accounts)**

| Variable | Default |
|---|---|
| `TENANT_NAME` / `TENANT_SLUG` | `PharmaRep` / `pharmarep` |
| `SEED_ADMIN_EMAIL` | `admin@pharmarep.local` |
| `SEED_MGR_EMAIL` | `mgr@pharmarep.local` |
| `SEED_MR_EMAIL` | `mr@pharmarep.local` |
| `SEED_ADMIN_PASSWORD` | `Admin@1234` — **change before going live** |

> **Secrets checklist:** rotate `JWT_SECRET`, `MINIO_ROOT_PASSWORD`, DB password,
> and the seed password before exposing the host. Never commit `.env`.

---

## 5. Provision the database (Option A)

If reusing an existing Postgres container, create the DB and user once:

```bash
docker exec -it postgres psql -U postgres
```

```sql
CREATE USER pharmarep_user WITH PASSWORD 'CHANGE_ME_DB_PASS';
CREATE DATABASE pharmarep OWNER pharmarep_user;
GRANT ALL PRIVILEGES ON DATABASE pharmarep TO pharmarep_user;
\q
```

Make sure `DATABASE_URL` in `.env` matches these credentials and the
`postgres` service hostname reachable on the shared network.

(Option B creates the database automatically via the bundled Postgres service.)

---

## 6. Build images

```bash
docker compose -f docker-compose.prod.yml build
```

First build takes a few minutes (installs deps, runs `prisma generate`, compiles
the API to `dist/`, and builds the Next.js standalone web bundle). The web image
bakes `NEXT_PUBLIC_API_URL` at build time — **rebuild web** if that URL changes.

---

## 7. Start storage and run migrations

Object storage (MinIO) lives in its own standalone stack on the host — e.g.
`/opt/infrastructure/minio/docker-compose.yml` — started **once**, independent
of this repo, and left running. If it's already up (the normal case on a
shared VPS), there's nothing to do here except confirm the bucket exists.

If you're standing up a **fresh** MinIO instance from scratch, start it from
its own compose file and bootstrap the bucket once with `mc` against the
running container:

```bash
# From wherever your standalone MinIO stack lives, e.g.:
cd /opt/infrastructure/minio && docker compose up -d

# One-time bucket bootstrap (skip if the bucket already exists)
docker exec -it minio sh -c \
  "mc alias set local http://localhost:9000 \$MINIO_ROOT_USER \$MINIO_ROOT_PASSWORD && \
   mc mb --ignore-existing local/\${STORAGE_BUCKET:-pharmarep} && \
   mc anonymous set download local/\${STORAGE_BUCKET:-pharmarep}/public"
```

Then apply database migrations:

```bash
docker compose -f docker-compose.prod.yml run --rm api \
  npx prisma migrate deploy --schema=prisma/schema.prisma
```

`migrate deploy` applies every pending migration in order and is safe to
re-run (it only applies what's missing).

---

## 8. Seed starter accounts (first install only)

```bash
docker compose -f docker-compose.prod.yml run --rm api \
  npx tsx prisma/seed.ts
```

The seeded credentials (super_admin / manager / mr) print to the console. Save
them, then change the password after first login.

> Skip this on an existing database that already has users.

---

## 9. Start all services

```bash
docker compose -f docker-compose.prod.yml up -d
```

Containers come up: `api` (host `127.0.0.1:4100`) and `web`
(host `127.0.0.1:3100`). MinIO should already be running independently, per §7.

---

## 10. Background workers (queues)

PharmaRep OS uses **BullMQ** (Redis) for asynchronous jobs — AI insights,
predictions, incentive calculation, notifications, audit, report generation. The
worker entrypoint is a **separate process** (`dist/workers/index.js`).

The production Compose file includes it as an additional container using the
same API image and Firebase credential mount. Start it with the API and web:

```bash
docker compose -f docker-compose.prod.yml up -d api web worker
```

> Without a worker process, the synchronous app works, but queued jobs
> (e.g. report PDFs, AI insights, scheduled notifications) will not be processed.
> Verify worker logs after first deploy.

---

## 11. Reverse proxy + TLS

### Option 1 — Caddy (recommended, auto-TLS)

Add to your `/etc/caddy/Caddyfile` (or import `infra/caddy/pharmarep.Caddyfile`):

```
api.sales.<yourdomain> {
    reverse_proxy 127.0.0.1:4100
}

sales.<yourdomain> {
    reverse_proxy 127.0.0.1:3100
}
```

```bash
sudo systemctl reload caddy   # Caddy auto-provisions Let's Encrypt certs
```

### Option 2 — Nginx + certbot

Use `infra/nginx/conf.d/pharmarep.conf` as a starting point: two server blocks
proxying to `127.0.0.1:3100` (web) and `127.0.0.1:4100` (api), then issue certs:

```bash
sudo certbot --nginx -d sales.<yourdomain> -d api.sales.<yourdomain>
sudo systemctl reload nginx
```

---

## 12. Verify the deployment

```bash
# API health — expect {"ok":true}
curl https://api.sales.<yourdomain>/healthz

# Web dashboard — expect HTTP 200
curl -I https://sales.<yourdomain>

# Tail logs
docker compose -f docker-compose.prod.yml logs -f api web worker
```

Then open `https://sales.<yourdomain>` and log in with the seeded admin account.

---

## 13. Upgrades / redeploy

```bash
cd /srv/pharmarep
git pull origin main

# Rebuild changed images
docker compose -f docker-compose.prod.yml build

# Apply any new migrations BEFORE restarting app containers
docker compose -f docker-compose.prod.yml run --rm api \
  npx prisma migrate deploy --schema=prisma/schema.prisma

# Roll the services
docker compose -f docker-compose.prod.yml up -d
```

Postgres, Redis, and MinIO are intentionally **not** part of this flow — each
is its own separate, long-lived stack (e.g. `/opt/infrastructure/<service>/`)
that only needs to be brought up once, or after a host reboot. Regular app
redeploys never rebuild or restart them.

Restart a single service:

```bash
docker compose -f docker-compose.prod.yml restart api
```

---

## 14. Backups

| Data | How to back up |
|---|---|
| **PostgreSQL** | `docker exec postgres pg_dump -U pharmarep_user pharmarep > backup_$(date +%F).sql` |
| **MinIO files** | Back up the `minio-data` volume (e.g. `docker run --rm -v minio-data:/data -v $PWD:/backup alpine tar czf /backup/minio_$(date +%F).tgz /data`) or use `mc mirror` to off-site storage |
| **Redis** | Transient (queues/cache) — not critical to back up, but persist the volume if you use scheduled jobs |
| **.env** | Store securely off-host (it holds all secrets) |

Restore Postgres:

```bash
cat backup_YYYY-MM-DD.sql | docker exec -i postgres psql -U pharmarep_user pharmarep
```

Automate `pg_dump` + MinIO mirror via cron; keep ≥ 7 daily + 4 weekly copies.

---

## 15. Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| API can't reach DB | `DATABASE_URL` host/creds wrong, or not on `SHARED_NETWORK_NAME`. Check `docker inspect`. |
| `web` shows API errors | `NEXT_PUBLIC_API_URL` was wrong at **build** time — rebuild web image. |
| CORS errors in browser | Add the web origin to `CORS_ORIGINS` and restart API. |
| Login branding wrong | Set `PRIMARY_TENANT_SLUG` to your tenant slug; restart API. |
| File uploads fail | MinIO not healthy / bucket not created — check `minio` + `minio-init` logs. |
| Queued jobs never run | The `worker` container isn't running (see §10). |
| Migrations fail | Run `migrate deploy` manually and read the error; ensure DB user owns the schema. |
| TLS not issued | DNS not pointing at host yet, or port 80/443 blocked — Caddy needs them open. |

Useful commands:

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f <service>
docker compose -f docker-compose.prod.yml down          # stop all
docker compose -f docker-compose.prod.yml down -v        # stop + remove volumes (DESTRUCTIVE)
```

---

## 16. Security hardening checklist

- [ ] Rotate `JWT_SECRET`, DB password, `MINIO_ROOT_PASSWORD`, seed password.
- [ ] API & Web bound to `127.0.0.1` only; reverse proxy is the sole public entry.
- [ ] HTTPS enforced (HSTS via proxy); HTTP redirects to HTTPS.
- [ ] `CORS_ORIGINS` restricted to your exact web origin.
- [ ] `ENABLE_DOCS` left **unset** in production unless intentionally exposing docs.
- [ ] `BULL_BOARD_TOKEN` set if the queue dashboard is enabled.
- [ ] `.env` permissions `600`, never committed.
- [ ] Regular backups verified by a test restore.
- [ ] Host firewall allows only 80/443 (+ SSH) inbound.

---

## Appendix A — Self-contained compose override

For Option B (no existing Postgres/Redis/MinIO), create
`docker-compose.override.yml` next to the prod file to bundle the datastores:

```yaml
services:
  postgres:
    image: postgres:16-alpine
    container_name: mgsales_postgres
    restart: unless-stopped
    environment:
      POSTGRES_USER: pharmarep_user
      POSTGRES_PASSWORD: CHANGE_ME_DB_PASS
      POSTGRES_DB: pharmarep
    volumes:
      - pg-data:/var/lib/postgresql/data
    networks: [pharmarep]

  redis:
    image: redis:7-alpine
    container_name: mgsales_redis
    restart: unless-stopped
    volumes:
      - redis-data:/data
    networks: [pharmarep]

  minio:
    image: minio/minio:latest
    container_name: mgsales_minio
    restart: unless-stopped
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: ${MINIO_ROOT_USER}
      MINIO_ROOT_PASSWORD: ${MINIO_ROOT_PASSWORD}
    volumes:
      - minio-data:/data
    networks: [pharmarep]
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:9000/minio/health/live"]
      interval: 15s
      timeout: 5s
      retries: 5

  api:
    networks: [pharmarep]      # override: no external shared-net needed
    depends_on:
      - postgres
      - redis
      - minio

  web:
    networks: [pharmarep]

volumes:
  pg-data:
  redis-data:
  minio-data:
```

With this override, set in `.env`:

```
DATABASE_URL=postgresql://pharmarep_user:CHANGE_ME_DB_PASS@postgres:5432/pharmarep?schema=public
REDIS_URL=redis://redis:6379/0
STORAGE_ENDPOINT=http://minio:9000
```

Compose automatically merges `docker-compose.override.yml`, so the same
commands in §6–§9 apply (no external network required). Remove the
`shared-net` references from the API/Web services if you go fully
self-contained. Note this still bundles the datastores in the same file as
`api`/`web`, so a broad `docker compose up -d` will re-evaluate them too —
acceptable for Option B's single-host, no-shared-infra case, but if you want
the restart isolation of Option A while self-hosting the datastores, run
`postgres`/`redis`/`minio` as their own standalone stacks instead (e.g.
`/opt/infrastructure/<service>/docker-compose.yml`, each on the `shared-net`
network) rather than bundling them here.

---

For the functional/feature documentation and test plan, see
[USER_GUIDE.md](USER_GUIDE.md).
