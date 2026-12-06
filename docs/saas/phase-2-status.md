# Phase 2 status: platform console and tenant admin

Built on top of Phase 1. Everything below is in `apps/api` and `apps/web`.

## Platform console (product owner)

Web area `/platform` with its own sign-in. API prefix `/api/v1/platform`.

| Screen | What it does |
| --- | --- |
| Sign in | Email and password; 8 hour token kept in the browser tab only |
| Organisations | Search and filter by status and plan; create an organisation |
| Organisation, Overview | Usage (users, doctors, visits and orders in 30 days), subscription, admins, this month estimate with GST, recent changes |
| Organisation, Plan and seats | Plan, valid until, minimum and maximum users, free warehouse users, rate override, GSTIN, billing contact, note; live estimate |
| Organisation, Features | Every feature with a badge (In plan, Added, Trial, Removed, Not in plan); change, reset to plan, copy from another organisation, show only differences; dependency warnings |
| Organisation, Actions | Suspend with reason, reactivate, extend validity, resend the first admin invitation |
| Plans | Feature by plan matrix with checkboxes; edit name and price; new plan or clone; make inactive; dependency check with "save anyway" |
| Feature catalogue | Read-only list with dependencies, web or mobile, and how many organisations use each feature |
| Platform admins | Add, disable, reset password; cannot disable yourself or the last admin |
| Audit and requests | Feature requests from customer admins, and every change made in the console |

Rules enforced by the API:

- Platform tokens use a separate secret. A tenant token fails on `/platform`, a platform token fails on every tenant route.
- Every write is recorded in `PlatformAuditLog` and bumps the organisation's `entitlementRevision`, so open sessions refresh.
- A feature override is stored only when it differs from the plan. Reason is required for Added and Removed. An end date is allowed only on Added.
- Suspending signs everyone out and blocks every request. Reactivating a lapsed organisation needs a new validity date first.
- Plan edits that break dependencies are refused unless acknowledged.

## Tenant admin

| Item | What it does |
| --- | --- |
| My plan | Settings, My plan: plan, status, valid until, seats used against the limit, every feature as included or not, "Request" buttons |
| Feature requests | Stored for the platform owner (shown under Audit and requests); at most 5 a day per organisation |
| Users, Import from Excel | Template, validate, import. Rows with errors are skipped and returned to fix. Rows past the seat limit are rejected. Managers can point to users in the file |
| Invitations | Invited people get an email with a 7 day link to choose a password. No password is emailed or shown |
| Forgot and reset password | New public pages `/forgot-password` and `/reset-password` (the API existed; the screens did not) |
| Inactive organisation | A signed-in user is returned to sign-in with a clear message |

## Fixes found on the way

- Invitation emails were queued but nothing ever sent them (`invite_email` fell through to the reminder job). The notifications worker now sends a password-setting link.
- Public sign-up is now off unless `ALLOW_PUBLIC_SIGNUP=true`.
- `.env.production.example` and `.env.prod.example` held real-looking secrets. They were replaced with `change-me-...` placeholders in this repo. The original repository still has them, so rotate those secrets if they were ever used.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PLATFORM_JWT_SECRET` | Required in production, at least 32 characters, must differ from `JWT_SECRET` |
| `WEB_URL` | Base URL used in invitation and reset links |
| `ALLOW_PUBLIC_SIGNUP` | `true` only for demos |

Create the first platform admin:

```bash
PLATFORM_ADMIN_PASSWORD='at-least-12-chars' pnpm --filter api data:create-platform-admin -- --email=you@company.com --name="Your Name"
pnpm --filter api prisma:seed-entitlements
```

## Verified

- API and web typecheck pass. Web production build passes (platform, reset and forgot pages compile).
- New unit tests: about 60 (platform routes, tenant account, entitlement logic, billing, tokens, invite email, slugs). Web: 8.
- **Integration test on a real PostgreSQL 18** (`src/integration/saas-platform.integration.test.ts`, 15 tests, passes): create organisation, invite and choose password, sign in, Core plan blocks orders, per-organisation feature switch with trial, seat limit on invite and import, bulk import with manager links, plan upgrade bumps the session revision, editing a plan changes its organisations, feature request, token separation, suspend and reactivate, lapsed validity, a tenant with no plan stays unrestricted, tenant isolation.
- The Phase 1 migration applied cleanly on top of the existing schema and left no difference from `schema.prisma`.
- Full API suite: 2,702 pass, 34 fail. The same 34 fail on the untouched Avenza code. Web: 191 pass, 2 fail, also failing before (travelSummary, searchInputUsage).

Run the integration test on a disposable database:

```bash
createdb avenza_scratch && DATABASE_URL=postgresql://user:pass@localhost:5432/avenza_scratch pnpm --filter api exec prisma db push
SAAS_INTEGRATION_DATABASE_URL=postgresql://user:pass@localhost:5432/avenza_scratch pnpm --filter api exec vitest run src/integration
```

## Known gaps

- Read-only impersonation of an organisation (in the first spec) is not built. It needs a read-only mode in the tenant API.
- Existing Prisma migrations do not apply from an empty database (an old migration references the Farm table before it exists). Existing databases are unaffected. New environments need `prisma db push` or a repaired baseline migration. Worth fixing before the first fresh deployment.
- Emails need SMTP and the notifications worker running. If not, share the invite link shown in the console.
- Manual invoicing only. The estimate is a preview; free warehouse users are counted by warehouse custody.
- The platform console has no automated browser tests yet; it was checked by typecheck, build and the API integration test.
- Mobile is not rebranded and does not yet show the plan page (Phase 6).
