> **Neusaat Avenza SaaS build in progress.** This repo was copied from PharmaRep OS and is being extended with a super-admin platform console, plan and feature management, and HRMS. Read docs/saas/session-handoff.md first (current state, open threads, working rules), then docs/saas/README.md. The text below describes the original codebase.

# CLAUDE.md

This document provides context for Claude Code working on the **Neusaat PharmaReps** codebase — a multi-tenant pharma field-force SaaS platform codenamed **PharmaRep OS**.

## Project Overview

Neusaat is a multi-tenant B2B SaaS platform designed for Indian pharmaceutical companies to manage medical representatives (MRs), field visits, routes, samples, DCRs (Detail Call Reports), expenses, and principal/brand tracking — with built-in anti-fraud and AI-powered analytics.

The product is organized into **9 incremental phases** (see `docs/plan.md` for the full roadmap). Current work is focused on Phase 7 (Fraud Lock + Advanced Features).

### Monorepo Structure

```
apps/
  web/          # Next.js 15 dashboard (Admin + Manager)
  mobile/       # React Native (Expo) — MR check-in, GPS selfie, offline queue
  api/          # Fastify backend + Prisma (PostgreSQL) + Redis (BullMQ)
packages/
  shared/       # Zod schemas, constants, types shared across apps
infra/
  nginx/        # Reverse proxy config
  certs/        # Let's Encrypt certificates
tests/
  e2e/          # Playwright end-to-end tests
docs/
  plan.md       # 9-phase product roadmap
  technical.md  # Architecture, services, data flows
```

### Platform

- **Development:** Windows 11 (PowerShell), code pushed to GitHub → auto-deployed to Ubuntu VPS via git pull.
- **Production:** Single Ubuntu 24.04 VPS (Hetzner), managed by the user. Services run as systemd units, reverse-proxied via Nginx + Let's Encrypt HTTPS.
- **CI/CD:** None yet — manual `git pull` deployment (Phase 8 goal).

## Technology Stack

### API (`apps/api`)
- **Runtime:** Node.js (ESM), `tsx watch` for dev
- **Framework:** Fastify 5.x with plugins (`@fastify/jwt`, `@fastify/cors`, `@fastify/cookie`, `@fastify/helmet`, `@fastify/rate-limit`, `@fastify/multipart`)
- **Database:** PostgreSQL via Prisma 6.x ORM (schema: `apps/api/prisma/schema.prisma`)
- **Queue/Cache:** Redis with BullMQ (job processing: PDF reports, email, webhooks, AI insights, offline sync)
- **File Storage:** AWS S3 SDK (presigned URLs for uploads — selfie photos, report PDFs)
- **Testing:** Vitest + Supertest
- **Auth:** JWT (access + refresh token rotation with family/revoke), bcryptjs password hashing
- **Security:** Helmet headers, CORS, rate-limiting, input sanitization (`sanitize-html`)
- **Observability:** Pino logger (`pino-pretty` in dev), Sentry error tracking

### Web (`apps/web`)
- **Framework:** Next.js 15 (App Router, React 19 RC)
- **State:** Zustand (global UI/state), TanStack React Query (server state / data fetching)
- **Styling:** Tailwind CSS v4 beta, `clsx` for conditional classes
- **Forms/Validation:** Zod schemas (from `@neusaat/shared`)
- **Charts:** Recharts, Maps: Leaflet + react-leaflet
- **Animations:** Framer Motion (as `motion`)
- **Testing:** Playwright E2E

### Mobile (`apps/mobile`)
- **Framework:** React Native (Expo ~54)
- **Navigation:** Expo Router (file-based), React Navigation
- **State:** Zustand, TanStack Query
- **Offline:** MMKV + AsyncStorage persistence, custom sync queue
- **Geo-Fencing:** expo-location, background task on visit start/end
- **Anti-Fraud:** GPS selfie capture, liveness check, device integrity detection
- **Push Notifications:** FCM tokens stored in DB (`FcmToken` model)
- **State Sync:** Offline-first with `SyncProvider` — mutations queued, synced when online
- **Testing:** Jest

### Shared (`packages/shared`)
- Zod validation schemas for API contracts, request/response types
- Common constants (roles, statuses, enums)
- TypeScript types shared across web, mobile, and API
- Imported as `@neusaat/shared` (package.exports in `packages/shared/package.json`)

## Key Conventions

### Database
- All models are **multi-tenant** — every table has `tenantId` + cascade delete on `Tenant`.
- IDs use Prisma `cuid()`.
- Enums: `Role` (super_admin, admin, manager, mr), `DcrStatus`, `VisitStatus`, `ExpenseStatus`, `AlertSeverity`.
- Location integrity: `VisitIntegrity`, `LocationTrail`, `RepLocationStats`, `SelfieVerification` models.
- Phase 7 additions: `Strike`, `UnlockRequest`, `CaseSequence`, `DoctorRelationshipScore`, `SampleAllocation`, `RepTarget`, `PrescriptionIntent`, `Principal`, `ChurnPrediction`, `VisitPrediction`, `WebhookConfig`, `WebhookDeployment`.

### API Routes (Fastify)
- Routes are organized by feature under `src/routes/` (e.g., `auth`, `visits`, `dcrs`, `expenses`, `reports`, `integrity`, ` strikes`, `unlock`, `principals`, `predictions`, `webhooks`).
- Authentication middleware: JWT verification + tenant scoping (users only see their tenant's data).
- Request validation via Zod schemas from `@neusaat/shared`.
- Error handling: Centralized error handler plugin.
- Workers: `src/workers/` — BullMQ processors for async tasks.

### Web App
- Next.js App Router with server and client components.
- Pages under `app/` — layout, `(auth)/` for login/register, `(dashboard)/` for authenticated pages.
- Data fetching via React Query hooks that call the Fastify API.
- Providers: `QueryProvider` (React Query client), `ThemeProvider` (dark/light mode).
- Accessibility: Skip-to-content link.

### Mobile App
- Expo Router file-based navigation (`app/` directory).
- Offline-first architecture: `SyncProvider` manages online/offline state, mutations are queued and replayed.
- Location tracking starts automatically on visit check-in, stops on check-out.
- Anti-fraud: GPS selfie on visit start, liveness detection, device integrity checks.
- State persisted to disk via Zustand + MMKV middleware.

## Development Commands

### API
```bash
cd apps/api
npm run dev            # tsx watch src/index.ts
npm run dev:workers    # tsx watch src/workers/index.ts (separate terminal)
npm run typecheck      # tsc --noEmit
npm run prisma:generate
npm run prisma:migrate
```

### Web
```bash
cd apps/web
npm run dev            # next dev
npm run typecheck
npm run e2e            # playwright test
npm run e2e:ui         # playwright test --ui
```

### Mobile
```bash
cd apps/mobile
npm run dev            # expo start
npm run android
npm run ios
npm run web
```

### Shared
```bash
cd packages/shared
npm run build          # tsc
npm run typecheck
```

## Environment Variables

### API (`.env`)
- `DATABASE_URL` — PostgreSQL connection string
- `REDIS_URL` — Redis connection string
- `JWT_SECRET` — JWT signing secret
- `JWT_ACCESS_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN`
- `SMTP_*` — Nodemailer configuration for emails
- `S3_*` — AWS S3 / compatible storage credentials
- `SENTRY_DSN` — Sentry error tracking
- `MOBILE_SYNC_SECRET` — HMAC secret for mobile offline sync auth

### Web (`.env.local`)
- `NEXT_PUBLIC_API_URL` — Base URL of the Fastify API

### Mobile (`.env`)
- `EXPO_PUBLIC_API_URL` — Base URL of the Fastify API
- `EXPO_PUBLIC_FCM_CREDENTIALS` — Firebase cloud messaging config

## Production Deployment

- Single Ubuntu VPS, services managed via systemd.
- Nginx reverse proxy with Let's Encrypt HTTPS certificates.
- Docker Compose for infrastructure services (PostgreSQL, Redis).
- Node services (API, Web) run as systemd units with pm2 or native.
- Deployment: manual `git pull origin main` + `npm install` + restart.

## Key Domain Concepts

- **MR (Medical Representative):** Field sales rep who visits doctors.
- **DCR (Detail Call Report):** Report filed after doctor visits, tracks visits count.
- **Route:** Planned sequence of doctor waypoints for an MR on a given day.
- **Principal:** Pharma manufacturer/brand whose products an MR carries.
- **RCPA (Regular Competitive Prescription Analysis):** Tracking competitor product prescriptions at a doctor.
- **Fraud Score:** Composite score (0-100) computed from GPS proximity, check-in velocity, selfie liveness, device integrity.
- **Strikes:** Automatic account locks when fraud score exceeds threshold (3 strikes = lockout).
- **Unlock Request:** Formal appeal process with case ID (e.g., `PR-2025-000001`), evidence submission, manager review.

## Memory Files

Related context lives in `.claude/projects/.../memory/`. Check there for user preferences, past decisions, and project-specific knowledge before making assumptions.
