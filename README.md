# PharmaRep OS

Multi-tenant B2B SaaS for Indian pharma companies to manage field sales reps.

Attendance integration boundary: see [eSSL → HRMS → Avenza](docs/essl-hrms-attendance-integration.md). Avenza never connects directly to eSSL.

## Structure

- `apps/web` — Next.js 15 + React 19 + Tailwind v4 dashboard
- `apps/api` — Fastify 5 + Prisma 6 + Zod backend
- Mobile (Flutter) lives in a separate repo — do not touch.

## Quickstart

```bash
pnpm install
pnpm dev        # web on :3000
pnpm dev:api    # api on :4000
```

## Tech

Next.js 15 · React 19 · Tailwind v4 (CSS-first) · motion/react · Zustand 5
· TanStack Query 5 · Fastify 5 · Zod · Prisma 6 · PostgreSQL 16 · Redis 7
· BullMQ
