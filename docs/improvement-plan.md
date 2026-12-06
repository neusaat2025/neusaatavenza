# PharmaRep OS — UI/UX Upgrade, Standardization & Competitor Parity Plan

_Last updated: 2026-06-20_

## Overview

Multi-tenant pharma sales-force automation (SFA) across three tiers, all mature:

- **API** (`apps/api`, Fastify + Prisma): ~90% feature-complete; significant backend
  capability has no UI yet.
- **Web** (`apps/web`, Next.js 15, 34 pages): strong design system (tokens + 14 UI
  primitives + accessibility baked in); needs standardization and gap-filling.
- **Mobile** (`apps/mobile`, Flutter, offline-first, anti-fraud, on-device AI): polished;
  needs layman-friendly UX for field reps.

The biggest opportunities are: (1) a lot of backend power has no UI yet, (2)
drift/standardization across the 34 web pages, (3) layman-friendliness on mobile, and
(4) a few modules that top India SFA apps have.

## Decisions (locked)

- **English only** — no regional/multilingual work.
- **Attendance + Leave are NOT built natively.** They live in a separate HRMS app and are
  consumed read-only via the existing HRMS integration (people/user details sync). No
  clock-in / leave-apply screens are built in PharmaRep.
- **Fraud auto-lock + re-enable workflow** — a high fraud/location-integrity score
  auto-locks the user; re-enabling requires a manager/admin approval flow
  (lock → review → approve & enable / keep locked / escalate).
- **Web session-timeout setting** — configurable idle timeout in the super-admin settings
  console that auto-logs-out the web user.

## Competitor benchmark (vs SANeForce, Ambit/CBO, MedRep, Swaas, C-Square)

**We match or beat them on:** DCR, RCPA, samples, expenses, tour plan/coverage, primary +
secondary sales, stockist/chemist, schemes, inventory/batches, e-detailing, CME events,
leaderboard/incentives, territories/org, geo-tag + selfie anti-fraud + strikes (most
competitors are weaker here), offline sync, and AI insights/predictions/dr-score (ahead of
market).

**Remaining gaps to consider** (after locked decisions):

1. Gift / Input / POB item distribution + balance tracking (partial today).
2. Joint working / co-visit (manager-accompanies-MR) tracking.
3. Doctor 360 birthday/anniversary reminders + greetings.
4. Tour-plan map editor (drag-drop waypoints).
5. TA/DA reimbursement policy/slab engine (auto-calc by grade) — partial.
6. Notice board / circulars / announcements.
7. Custom survey / feedback form builder.
8. Order-to-collection (outstanding / payment follow-up) — partial in orders.

> Attendance/Leave handled via HRMS integration. Multilingual dropped (English only).

## Workstreams

### A. Web design-system standardization (foundation)

- Add missing primitives in `apps/web/components/ui`: `Toast`, `Select/Combobox`, `Tabs`,
  `Breadcrumb`, `Pagination`, `Tooltip/Popover`; register a Toaster in
  `apps/web/app/(app)/layout.tsx`.
- Audit all 34 pages for drift (raw divs, inline pills, hardcoded colors) against
  `docs/ui-conventions.md`; enforce the `PageHeader` + `DataTable` + `EmptyState` +
  `Skeleton` archetypes and ensure every list page has loading/empty/error states.

### B. Web — fill backend-ready UI gaps (highest ROI, no new backend)

Backend exists but UI is missing/weak:

1. Fraud-review dashboard + `LocationTrail` map (`GET /fraud/visits`).
2. Unlock / appeal manager review (account-integrity routes).
3. "Best time to visit" predictions on doctor cards (`VisitPrediction`).
4. Churn risk focus-list in manager dashboard (`ChurnPrediction`).
5. Coaching cards display (`RepCoachingCard`).
6. Webhook admin panel (config CRUD + test + delivery logs).
7. Sample pre-allocation UI (monthly per-rep / product).
8. Batch-expiry alert dashboard (`ProductBatch` status).
9. Detailing analytics (per-rep / per-doctor engagement).
10. Tour-plan map editor (drag-drop waypoints).
11. Dr-score breakdown view.

### C. Mobile — layman-friendly UX (field reps)

- First-run guided onboarding with plain-language GPS/camera/notification permission
  pre-prompts.
- Fake-GPS / developer-mode errors → actionable "how to fix" help instead of cryptic blocks.
- Simplify conflict resolution to "Keep mine / Use server" with plain summaries.
- Guided AI model setup + download pause/resume + persistent notification.
- Receipt OCR capture UI (ML Kit already integrated) for expenses.
- "Test notification" button in settings.
- Peer-average placeholder for empty dr-score.
- Account-lock banner: clear "under review" state + appeal; unlock only after
  manager/admin approval.

### D. Cross-cutting features (parity + locked requests)

1. **HRMS attendance/people sync** surfaced read-only under Org/Team (no native attendance
   build).
2. Notice board / circulars (API + web publish + mobile feed).
3. Doctor birthday/anniversary reminders + greeting (worker + mobile alert).
4. Joint-working / co-visit tracking on `Visit` (manager field).
5. Survey / custom form builder (later phase).
6. **Fraud auto-lock + re-enable approval** — web locked-users list → case review
   (LocationTrail map + selfie + flags) → Approve & Re-enable / Keep locked / Escalate;
   mobile locked state + appeal. Routes: `account-integrity.ts`, `fraud.ts`.
7. **Web session-timeout setting** — super-admin per-tenant idle-timeout config; API tenant
   setting + GET/PATCH; web idle watcher in `app/(app)/layout.tsx` that clears auth on
   timeout.

### E. Security / cyber hardening (cross-stack OWASP pass)

- **API:** rate-limit coverage on auth + writes, helmet CSP, `sanitize-html` on all
  free-text, JWT refresh-family revoke correctness, account-lock middleware coverage,
  multi-tenant `tenantId` filter audit, HRMS apiKey encryption-at-rest, presigned-S3
  scoping.
- **Web:** `pr_at` cookie flags (httpOnly/secure/samesite), XSS via tenant branding
  override, CSRF on cookie auth, session-timeout enforcement.
- **Mobile:** secure-storage usage, demo-mode disabled in release, selfie/PII encryption +
  90-day purge verify, optional cert pinning.
- Run `pnpm audit` + `flutter pub outdated`.

### F. Testing / QA

- **Web:** expand Playwright e2e in `apps/web/e2e` for new pages + a11y.
- **Mobile:** real unit tests for `offline_queue`, `sync_notifier`, location integrity,
  `conflict_resolver` (today only 2–3 smoke tests).
- **API:** vitest + supertest for new fraud-review, session-timeout, and HRMS-sync
  endpoints.

## Phasing

1. **Foundation** — A (web primitives + drift audit) + E quick security wins + C1–C3
   critical mobile UX + D7 web session-timeout setting.
2. **Gap UIs + fraud lock** — B1–B6 high-impact web dashboards + D6 fraud auto-lock +
   re-enable approval workflow.
3. **Parity features** — D1 HRMS attendance sync surfacing, D2 notice board, B7–B11.
4. **Polish + AI** — C4–C8 mobile AI/OCR, D3/D4, F testing.

## Verification

- `pnpm --filter web typecheck` + Playwright e2e; `flutter analyze` + `flutter test`;
  API vitest.
- Manual a11y pass (keyboard, screen reader, reduced motion).
- Security: `pnpm audit`, OWASP Top-10 checklist, multi-tenant isolation test,
  session-timeout logout test.
