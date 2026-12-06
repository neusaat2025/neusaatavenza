# Role dashboards, version 2

This additive read model is disabled by default. No business record, workflow,
stock calculation, database schema, background timer or tracking policy changes
are required. Existing dashboard routes and the warehouse workspace remain.

## Rollout

1. Deploy the API before web/mobile. The profile responses add designation,
   departmentName and roleDashboardEnabled; old clients ignore these fields.
2. On a representative test tenant, merge `features.roleDashboards: true` into
   its existing settings JSON using the normal administrative deployment process.
   Do not replace the entire settings object. No tenant is enabled by this patch.
3. Compare `/dashboard/v2/overview`, `/performance` and `/breakdown` against the
   existing reports, using the same employee/date scope. Pilot rep, manager,
   manager-of-managers and admin accounts before production activation.
4. Roll back by setting the flag false. Existing clients return to the old
   workspace on their normal profile refresh. No data rollback is needed.

## Definitions and intentional differences

- Completed calls require Visit.status=completed. Managers' own calls are
  included in My work and in their superior's branch, once. Scheduled visits
  are not completed calls.
- Team excludes the actor and uses current authorised reporting descendants.
  Historical data is not a reconstruction of former reporting lines.
- Current workforce, employee/team filters and comparison rows require both an
  active local account and, for HRMS-linked users, active HRMS employment.
  Local-only active users remain eligible. Active descendants remain visible
  through inactive reporting managers. Period totals retain recorded historical
  activity, so they can include former employees absent from current roster rows.
  Workforce status participates in the dashboard cache key.
- Approved plans are read in batches from hash-verified approval snapshots,
  including the last approved revision while a new revision is being drafted.
  A missing/corrupt snapshot makes plan metrics unavailable, not zero.
- Plan fulfilment matches employee, tenant, business date and typed client ID;
  additional accepted visits remain additional calls. No synthetic stops are made.
- Client reach deduplicates client type/ID. Coverage uses the union of current
  active assigned clients, so shared clients are counted once. Client-location
  filters apply only to coverage, not employee targets, DCRs or total calls.
- Call targets use configured calendar months. Arbitrary custom ranges are not
  prorated. Sales targets retain the existing period/status/rep eligibility rules.
  Employees without targets remain in total activity but outside target achievement.
- Primary and secondary order values stay separate. Samples keep saved product
  unit definitions; historical records without a unit snapshot use legacy units.
- Today/week/month comparisons use equivalent elapsed periods. Full historical
  periods use complete comparisons. Zero baseline has absolute change only.
- DCR overdue requires a recorded deadline. Automatic submissions are separate.
  Location gaps, kilometres, battery or upload delays never generate grades.

## Access and caching

Every read resolves active identity, RBAC, reporting scope and operational HQ
scope before looking in Redis. Keys include actor, tenant, permission set, access
revision, selected employee IDs, period and filters. Redis waits are bounded;
cache failure does not block ordinary reads. Overview expires in 30 seconds;
performance/breakdown in five minutes. Successful mutations invalidate the active
tenant's read cache. Client refreshes use existing resume/recovery mechanisms.

The mobile cache remains account/access-revision isolated. Locally queued work is
shown separately from server totals. Screen actions and overview do not wait for
charts. Breakdown totals cover the complete selection; pages contain 50 rows.

Queue counts use existing assigned/reporting authority and stock-stage checks.
Admin DCR routing issues are labelled as assignment work, not direct approval.
Links carry the intended queue, which the destination independently authorises.
The displayed oldest date is the oldest pending record's recorded creation date
(submission date for stock requests). It is not presented as time spent at the
current approval stage: legacy workflows do not consistently record that timestamp.

## Validation required before activation

Run API unit tests/typecheck/build, web tests/typecheck/build, focused Flutter
tests and analysis. Compare API cold/warm p95 on representative database copies
for small/large hierarchies; mocked tests are not a database performance benchmark.
Review query plans before adding indexes separately.

On Samsung, check cached readiness (<1 second), account switching, offline resume,
manager My work, team branch totals, approval links and Admin Activity. Verify no
new GPS acquisitions or background dashboard polling. ADB currently reports no
connected device in this implementation session, so physical acceptance remains
pending. Do not claim battery or production-latency improvements from unit tests.

Privacy-safe dashboard processing durations are logged for slow API reads. The
existing diagnostics feature allowlist now includes `dashboard`; collection still
requires the existing diagnostics pilot flag. There is no new telemetry service.

## Reference-led mobile and web presentation

### Field Pulse presentation

The shared headers use original bundled field scenery with role-specific
foreground illustrations and Avi retained for My work. The optimized WebP is
approximately 64 KB per client; generation provenance and the prompt are in
`docs/assets/field-pulse-artwork.json`. The image contains no operational facts.

White surfaces, teal accents, a compact metric strip on web, and permission-aware
next actions follow the reference. Call targets have a bounded achievement ring
with exact values; secondary sales targets remain separate. Coverage retains its
reached/assigned definition and independent type measures. Today’s existing stop
strip preserves genuine times and statuses. No rankings, geographic map, large
footer banner, dashboard data request, polling or location acquisition was added.

The existing navigation, rollout flag, interfaces and offline/session behaviour
remain. No API or schema change is required for this visual refresh.

Field Pulse validation (1 November 2026): 18 web unit tests and 17 browser
scenarios passed. The 72-test dashboard suite passed, followed by 59 focused
layout/Avi checks after the final target layout refinement. Web type checking,
targeted Flutter analysis, web production build and Android debug build passed.
The Samsung was updated in place with its signed-in session retained; 20 scroll
cycles each in My work and Team produced zero dashboard requests, provider loads,
disposals or refreshes. Fixture captures and actual-device before/after screens
are in the existing ignored preview directories. Production deployment and a
release app bundle were not part of this delivery.

The existing role-dashboard flag also controls the reference-led layouts. No new
environment variable, database migration, or infrastructure service is required.
Organisation Business/Operations selection is an account-scoped local preference,
not a change to permissions or server calculations.

Additive response fields are `today.stops` (at most eight personal approved stops,
with total count, actual completion and available recorded appointment times),
`plannedSeries`, `salesSeries`, and breakdown `plannedCalls`. Primary and secondary
order values remain separate. Primary daily values are grouped in PostgreSQL.
All previous response fields remain available to older clients.

Charts use daily buckets through 31 days, seven-day buckets through 120 days,
then calendar months. Partial buckets are labelled and exact values remain
available in chart details. Coverage is reached versus assigned, with separate
client-type counts. No ranking, map polling, background dashboard timer or
per-card request is introduced. Leadership artwork is bundled vector drawing.

Fixture captures live in the ignored mobile `build/dashboard-previews` and web
Playwright output directories. They are labelled and never served as live data.

Reference-redesign validation (31 October 2026): 25 API tests, 44 Flutter tests,
six web unit tests and 12 mocked browser scenarios passed. API/web production
builds, Android debug build and targeted Dart analysis passed. The Samsung was
updated in place with its credentials and queues retained; opening and lower
performance screenshots were captured using its existing manager account.
Other roles and sparse/offline/restricted/failure states were verified with
labelled fixtures. Controlled profile-mode readiness/overhead benchmarks and
production activation remain rollout checks; screenshots are not latency proof.

Deploy the compatible API before the web/mobile release. No new dashboard
settings are required. Missing new series remain unavailable on older APIs,
and effective RBAC also filters cached metrics, comparisons and coaching.

## Implementation checks

### Stable scrolling and Sales extension

- Personal and Team Overview show separate, equally styled Primary orders and
  Secondary sales cards when permitted. Each opens its own Sales type. Cards sit
  side by side at tablet/desktop widths and stack on phones. Only Secondary sales
  shows configured target progress; values are never summed. Both reuse the
  existing performance response, including older APIs' primary order totals.
  An absent primary comparison is labelled unavailable rather than a zero baseline.
- Mobile retains the header and opened optional panels, preserves its scroll
  controller, coalesces refresh triggers, and refreshes only active queries.
  Equivalent permission publications do not restart dashboard reads. Scope and
  permission fingerprints partition caches; in-flight transport sharing is also
  bound to the originating session. Avi pauses animation/speech off-screen.
- Personal and Team views offer Overview/Sales with an account-scoped preference.
  Organisation retains Business/Operations. Sales defaults to secondary when
  permitted, with separate primary order analysis and no combined revenue figure.
- `section=sales` adds grouped current/comparable-period values, counts, client
  mix, configured-target cumulative progress and paginated employee/branch
  comparisons. `salesType`, `sort`, `group`, `search` and `page` control the read.
  Legacy performance and breakdown fields remain available. Sales reuses the
  scoped operations cache instead of repeating its full calculation.
- Achievement includes configured employees only. Untargeted sales remain
  visible separately; incompatible target periods are not prorated. Complete
  months with different lengths explicitly retain additional previous-period
  days outside the aligned chart. Temporary failures retain authorised cached
  sections with a saved-data notice.
- No database migration, new environment switch, polling, location acquisition
  or business-workflow change is required. Deploy the compatible API before
  web/mobile; older APIs show an explicit detailed-sales unavailable state.

- API and web type checks and production builds passed.
- Focused API tests passed for dashboard periods, scopes/calculations, shared
  reporting approval authority, DCR workflow and diagnostic validation.
- Web target-state tests and Flutter profile/cache/dashboard widget tests passed.
- Targeted Flutter analysis passed without issues.
- The mocked browser smoke test passed for Team/My work, HRMS identity, approval
  destinations, request deduplication and historical filters preserving today's
  actions. Desktop and 390-pixel layouts were inspected.
- No tenant was activated, no production data was changed, and no release mobile
  bundle was generated. Representative database latency benchmarks and controlled
  profile-mode performance comparisons remain rollout gates.

### Resumed validation (1 November 2026)

- A Samsung transition check reproduced a PageStorage collision: unkeyed
  workforce/waiting ExpansionTiles could read the dashboard's numeric scroll
  offset as their boolean expansion state. Separate keys fix this. Screen-level
  tests now switch Team/My work between Overview and Sales, with waiting requests
  and both legacy and detailed API responses; isolated card previews did not
  exercise this transition.
- Coalesced debug refresh logs include their reasons (resume, sync, route return).
  A refresh queued before leaving the dashboard is discarded when it is no
  longer the current route.
- Web cumulative chart tooltips render exact dates and money as a single SVG
  title string. Missing detailed sales finish with an unavailable comparison,
  rather than a permanent loading label, on both clients.
- Focused checks passed: 44 API tests, 14 web tests, 68 Flutter tests and 17
  mocked browser scenarios. API/web type checks and the API build passed.
- Final targeted Flutter analysis, the web production build and the Android
  debug APK build passed. The Samsung update used `adb install -r`; the signed-in
  manager session remained available without clearing app storage.
- On the final Samsung build, 20 up/down scroll cycles in each of Team Overview
  and My work Overview caused zero dashboard API calls, provider loads, provider
  disposals or refresh events. Logs and before/after captures are in the ignored
  `apps/mobile/build/dashboard-previews/resume` directory. The earlier build also
  made no dashboard calls in the baseline scroll run; the separately reproduced
  transition error, rather than scrolling alone, establishes the state-key bug.
- The connected Samsung uses the earlier production API. Detailed Sales shows
  its explicit unavailable state on that API; populated charts are validated by
  labelled shared fixtures. Deploy the compatible API to exercise live detailed
  Sales. No production deployment or dashboard flag change was performed.
- Controlled profile-mode readiness, frame/memory comparisons and representative
  database latency measurements remain pending. Debug launch timings and
  screenshots do not establish the one-second or five-percent acceptance goals.
