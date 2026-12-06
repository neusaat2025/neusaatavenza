# Android tracking transport pilot

Implementation date: 11 November 2026. This change is dormant until explicitly
enabled for named employees. No production policy, device installation, or
historical attendance/payment record is changed by building this release.

## Behavior and compatibility

- Moving capture remains 30 seconds. Native Android SQLite persists a point and
  allocates its sequence transactionally before reporting capture success.
- Adopted sessions upload routinely every 15 minutes, with an installation offset
  on the first deadline. A persisted deadline survives process restarts. Opening
  the app alone does not advance it.
- Visit completion, checkout and DCR submission request early work. Offline early
  requests remain durable; WorkManager waits for connectivity. Successful early
  work resets the routine deadline. Server retry instructions still apply.
- A persisted five-minute exclusive lease protects overlapping triggers. Each
  request contains at most 100 points; a worker handles at most four requests,
  rotating eligible sessions and scheduling continuation work.
- Only explicitly acknowledged points are removed. Rejections retain their
  original payload and reason. Missing segment/session dependencies retry;
  missing/expired upload credentials can be renewed by the original authenticated
  owner. A genuine 403 is retained rather than repeatedly refreshed.
- Old Dart queue records remain in their original store. Native capture is not
  copied into that queue. No queue cleanup, historical renumbering, or backfill is
  part of this release.
- New clients negotiate `field_transport_v1` on `/field-days/config` and day start.
  The server selects policy; a client cannot nominate itself for the pilot.
  Old clients keep the previous response and behavior.
- New sessions snapshot transport policy in nullable `FieldDaySession.transportPolicy`.
  Travel pricing snapshots are independent. An existing day is not retroactively
  adopted when an employee enters the pilot; start the pilot on a new workday.
- Adopted-session receipts and authenticated configuration refreshes convey
  rollback. Offline devices use their last valid policy until communication
  resumes. The receiver keeps the 20-minute tolerance for adopted historical
  sessions, even after rollback, so pending evidence remains safe to deliver.
- Capture timestamps, receipt timestamps and route gaps remain distinct. A newly
  received old location does not become a newly captured location.
- Technical gap incidents use existing deduplication and recovery cancellation;
  adopted technical incidents notify administrators without manager pushes.
  Genuine integrity/approval rules and the attendance 24-hour missing-data
  recovery policy remain intact.
- Manager pages use five-minute polling for an enabled tenant, only while visible.
  Permission/scope revalidation is unchanged. No additional location heartbeat or
  GPS subscription is added.

## Scoped operations (compiled Docker runtime)

The CLI writes existing tenant settings and an audit record in one transaction.
It validates every employee ID belongs to the tenant. Preview is the default;
`--apply` requires an explicit reason. These are templates: resolve identities
before substituting IDs. The supplied list replaces the pilot cohort.

```bash
# Read-only preview: initial batching stage, stationary controls off.
bash scripts/ops/field-transport-policy.sh --tenant TENANT_ID --enable \
  --users VIVO_EMPLOYEE_ID,SAMSUNG_EMPLOYEE_ID,DANIEL_EMPLOYEE_ID

# Apply only after the release gate and identity checks below.
bash scripts/ops/field-transport-policy.sh --tenant TENANT_ID --enable \
  --users VIVO_EMPLOYEE_ID,SAMSUNG_EMPLOYEE_ID,DANIEL_EMPLOYEE_ID \
  --apply --reason 'Approved three-device batching pilot; baseline recorded'

# Separate second stage after batching acceptance. Preview first without --apply.
bash scripts/ops/field-transport-policy.sh --tenant TENANT_ID --enable \
  --users VIVO_EMPLOYEE_ID,SAMSUNG_EMPLOYEE_ID,DANIEL_EMPLOYEE_ID \
  --stationary-users VIVO_EMPLOYEE_ID,SAMSUNG_EMPLOYEE_ID,DANIEL_EMPLOYEE_ID \
  --apply --reason 'Batching accepted; start separate stationary and optional-work pilot'

# Roll back scheduling, retaining receiver support and every stored point.
bash scripts/ops/field-transport-policy.sh --tenant TENANT_ID --rollback \
  --apply --reason 'Pilot stopped: describe observed safety failure'
```

Default container: `mgsales_api`; override `API_CONTAINER` if deployment differs.
The wrapper invokes `node dist/ops/field-transport-policy.js`; it does not require
source files or tsx inside the production image. Record the actual human operator
with the audit reason, because the container OS account may simply be `root`.
To roll back only the stationary stage, reapply the batching cohort without
`--stationary-users`. Never uninstall or clear app data to roll back.

## Preparation and deployment gate

1. Record deployed API/worker/web image digests, mobile build numbers, existing
   adaptive-capture settings and device/account identities. Verify Bhuvanendiran's
   Vivo, Gopinath's Samsung and Daniel's Samsung against authenticated employee IDs.
2. Verify a recent database backup and a restore rehearsal, plus populated local
   queue upgrade compatibility. Record baseline diagnostics with the new build
   and pilot controls off, so attempt classifications are comparable.
3. Build API/worker images with Prisma generation and compiled operations code.
   Apply additive migration `20261111090000_field_transport_policy` before new
   code reads the column. Do not edit travel pricing or historical receipts.
4. Deploy API support dormant. Use a health-checked replacement API and drain
   traffic while switching the proxy; gracefully stop/restart workers with
   durable work preserved. If parallel replacement is unavailable, use a
   low-traffic maintenance window. A single-container restart is not zero downtime.
5. Release the compatible mobile build internally, upgrade with pending queues,
   and verify legacy behavior before applying the cohort setting.
6. Do not enable batching until normal capture/retry/restart scenarios have no
   unexplained sequence conflicts or outside-session rejections.

The supplied ten-day log contains 11 report objects and 87 distinct
employee/installation/date/version rows (latest received row retained for any
duplicate). Its counters reproduce the previously quoted totals:

| Build | Sequence-conflict observations | Outside-check-in observations | Combined 401/403 observations |
| --- | ---: | ---: | ---: |
| 1.0.6+44 | Not measured in these rows | Not measured in these rows | 102 |
| 1.0.7+45 | 2,995 | 3,764 | 1,413 |
| 1.0.8+46 | 2,231 | 844 | 1,309 |
| Measured total | 5,226 | 4,608 | 2,824 |

Build 46 still contributes substantial observations: these are not exclusively
old-build problems. Counters are observations, not distinct lost points or
requests. The aggregate report cannot establish whether each was a new capture,
retained historical retry, or session-boundary defect. Correlate representative
request IDs with backend logs, original capture times and session boundaries
before enabling the pilot. This implementation preserves rejected evidence; it
does not claim to have explained or repaired every historical observation.

## Verification record and physical acceptance

Local verification: 93 selected API tests, 94 Flutter tests and 16 Android JVM
tests passed. API compilation and web type checking passed. Changed Flutter files
were analyzed; the final tracking-service analysis has no issues. Android tests
exercise SQLite on Robolectric API 28; they do not substitute for OEM background,
reboot, thermal, battery or full installed-app tests.

Automated coverage includes policy negotiation and tenant/owner scope, legacy
configuration, rollback, SQLite restart and additive upgrade, concurrent sequence
allocation, immutable retry/partial acknowledgment, lease exclusion and expiry,
persisted deadlines, business events during upload, blocked-session fairness,
stationary transitions, notification routing, tracking-health timestamps, and
identical route calculations with immediate versus delayed delivery. Existing
attendance, receipt, authentication and mobile diagnostic tests are retained.

Physical-device acceptance is a release gate, not something unit tests establish:

| Scenario | Required observation |
| --- | --- |
| Screen off, offline travel, reboot, process death | Capture resumes safely; original queue survives; no unexplained sequence/session rejection |
| Upgrade with populated queues, account switch | No lost rows, cross-owner credential use or duplicate native/Dart capture |
| Expired token, denied permission, VPS outage | Bounded retry; genuine denial retained; other eligible sessions progress |
| Interrupted response, duplicate batch, partial acknowledgment | Only acknowledged points removed; original retry payload retained |
| Offline check-in and checkout with pending evidence | Dependencies synchronize; evidence stays attached to original session/segment |
| Visit completion and DCR submission while connected | Upload starts within one minute, subject to OS restrictions/server backoff |
| Batching and rollback with backlog | Deadline persists; rollback preserves evidence; no new approval or false route-gap action |
| Stationary pilot: traffic stop, weak GPS, resumed motion | Three reliable fixes spanning 60s before 120s cadence; uncertainty/motion returns to 30s |
| Low battery and heat | Fresh governor readings defer optional AI/bootstrap only; essential evidence/business sync continues |
| Manager page hidden/backgrounded | No periodic network refresh; latest uploaded position shows capture time |

Stationary eligibility requires accuracy <=50m, speed <0.5m/s and all fixes
within 30m of the first. Invalid/unknown speed or accuracy resets qualification.
No second sensor service is introduced. This stage also gates optional-work
deferral and must be measured separately from initial batching.

## Measurement and expansion

Use administrator mobile-health diagnostics, with comparable work hours, route,
device/build, network conditions and battery state. New metrics separate routine,
business, retry and backlog attempts, 401 from 403, delivery within 20 minutes,
and business-event starts within one minute. Older builds without measurement
markers must not be treated as zero failures or zero latency. Delivery metrics
include all delivered evidence; additionally examine connected/unrestricted
intervals for the latency target rather than counting offline travel against it.

Measure app-attributed battery use per tracking hour using Android's UID battery
statistics/Android Studio profiler and retain the device baseline. Whole-device
battery percentage alone cannot attribute drain to Avenza. Compare thermal,
crash/ANR and capture-gap observations as well. Diagnostic improvements are not
proof of battery savings.

- Observe batching for three comparable working days: >=50% fewer routine upload
  attempts; >=95% of routine evidence within 20 minutes while connected and
  unrestricted; business uploads start within one minute.
- Require no unexplained increase in terminal rejections, capture gaps, crashes,
  ANRs or app-attributed battery use. Extend observation when inconclusive.
- Then enable stationary/optional-work controls separately and observe another
  three comparable working days, including route-accuracy comparison.
- Expand to approximately 25%, 50%, then all eligible devices, with at least two
  working days and acceptance review at each stage.
- On a safety failure stop expansion and disable the affected policy. Retain
  additive receiver/schema support, queues and diagnostics. A mobile correction
  requires a higher-version hotfix, never a downgrade/uninstall/data reset.

Attendance decisions, approvals, expense processing, paid history and genuine
compliance cases are outside automatic repair. No production acceptance is
claimed until the physical evidence and observation periods above are recorded.
