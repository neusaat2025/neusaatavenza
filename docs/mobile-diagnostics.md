# Mobile battery trend and app activity diagnostics

Android-only, opt-in tenant pilot. The default is disabled. No new service, GPS subscription, wake lock, alarm, monitoring container or permission is introduced.

## Deployment and pilot

1. Back up the database. Deploy the additive `20261029100000_mobile_diagnostics` migration and compatible API/worker image first. Existing source changes and their migrations must also be deployed in order.
2. Install the compatible mobile update without clearing existing credentials or queues.
3. Preview pilot configuration (all IDs must belong to the tenant):

```bash
bash scripts/ops/mobile-diagnostics-policy.sh --tenant TENANT_ID --enable --users USER_ID_1,USER_ID_2 --timezone Asia/Kolkata
# Apply the reviewed policy explicitly:
bash scripts/ops/mobile-diagnostics-policy.sh --tenant TENANT_ID --enable --users USER_ID_1,USER_ID_2 --timezone Asia/Kolkata --apply
```

The existing login/profile refresh distributes policy. No production policy is enabled by the code or migration. Limit the initial pilot to 5–10 users for 7–14 days. The user-facing profile response includes the purpose/retention notice; show the notice in Settings. No other-app activity or GPS coordinates are collected.

```bash
bash scripts/ops/mobile-health.sh --tenant TENANT_ID --email user@example.com --days 7
bash scripts/ops/mobile-health.sh --tenant TENANT_ID --user-id USER_ID --days 7 --format csv
bash scripts/ops/mobile-health.sh --tenant TENANT_ID --compare-versions --days 14
bash scripts/ops/mobile-health.sh --tenant TENANT_ID --name 'Name' --days 7
```

Ambiguous name matches list candidates without returning diagnostic records. Use an exact employee ID next. Access is through existing trusted Docker/VPS access, with read-only report queries. No public reporting endpoint. Reports aggregate observed buckets into employee/device/day/version rows by default; add `--buckets` for individual observations. Queue values use the last observed gauge, not a sum. CSV contains personal identifiers and should be handled as a support report.

## Collection and delivery

Counters are aggregated in native memory, flushed at most once per five minutes of existing activity plus lifecycle/checkpoint/upload opportunities. Sampling is limited to once per fifteen minutes, shared process-wide across Flutter engines through a local Flutter plugin. The plugin also registers in existing WorkManager engines. Foreground state comes from Activity lifecycle callbacks, so a headless engine cannot misclassify a visible app as background. The diagnostics SQLite database is separate from evidence and business queues, has a 2 MiB page ceiling, logical eviction starting at 1 MB, seven-day local retention, and a bounded rollback journal. The last unflushed counters may be lost after abrupt process death.

Reports contain device-wide battery levels/charging/thermal status and app process CPU/PSS, observed foreground/background/tracking periods, capture mode, location accuracy buckets and restarts, request latency buckets, selected request IDs, queue and screen timings. Some acquisition paths use the shared location-integrity hook; a missing metric means unobserved, not zero cost. Memory is average sampled PSS, not allocated Dart heap. Payload sizes are application-level approximations, not radio energy or TCP traffic. No new permission is requested.

Quiet HTTPS delivery follows successful business sync when its backlog is empty, plus an additional successful checkout opportunity. Ordinary successful uploads are six hours apart; checkout exceptions are limited to one per minute. Native leases serialise uploads across Flutter engines and expire after process death. At most three 64 KB batches are sent per opportunity. An incomplete backlog continues at later opportunities; business work has priority. Auth uses an existing credential snapshot without running refresh or global auth handlers. Temporary failures back off with jitter and Retry-After. Diagnostics errors never change login or business sync state.

No activity means no diagnostic wake-up or fabricated report. Native-only tracking retains summaries until authenticated Flutter execution is available. There is no midnight upload guarantee. Buckets retain their captured timezone/day. Missing reports do not prove that a device was unused. Server retention is thirty days, cleaned by the existing worker.

## Interpretation

Compare the same device models, app versions, observation coverage and workloads. Device battery percentage includes other apps, display and radio conditions. Only consecutive unplugged observations within twenty minutes contribute to observed percentage-point drop. Charging, increases and long gaps do not. Reports intentionally do not attribute exact battery percentages to GPS, screens or uploads. Version comparisons are descriptive, not controlled experiments.

## Validation protocol

### Passive connection extension

This extension adds logs only and uses the same pilot policy, retention, storage caps and upload opportunities. Deploy the API allowlist/report changes before the newer mobile build; optional JSON metrics require no additional migration or service.

The existing Flutter connectivity subscription supplies only `wifi`, `cellular`, `other`, `none` or `unknown`. An observation older than fifteen minutes is unknown. Android native evidence uploads snapshot transport during existing execution without probes or another listener. Transport type does not establish internet reachability. Transitions count consecutive known observations within fifteen minutes; delayed request completions cannot manufacture transitions. No network names, IPs, carrier details or additional permissions are collected.

Each shared-client HTTP attempt is measured before retry interceptors consume its result. Outcomes distinguish successful responses, 401/403, other client responses, 429, 5xx and typed transport failures. Flutter distinguishes connection/send/receive timeouts, TLS and connection errors. Native `UnknownHostException` provides a typed DNS failure; Flutter socket errors remain connection failures. Unknown errors do not expose exception text. Cancelled requests, local preflight failures and confirmed stale-session results are excluded. Post-completion session checks run asynchronously through the existing coordinator and cannot hold the request open. Refresh requests use the same observer. Native uploads have one producer and are not counted again in Flutter.

`executionTiming` reports counts/mean/histograms: <250 ms, 250-999 ms, 1-4.999 s, >=5 s. Flutter execution includes HTTP transport, server processing and response decoding; native timing covers connection through response-body read. `preparationTiming` separately measures Flutter interceptor preparation, including authentication coordination: <50 ms, 50-249 ms, >=250 ms. These are not internet speed or pure network latency. New timing fields remain unavailable for older builds; `connectionMeasurements` identifies attempts with the new breakdown. Connection-specific counts appear in `networks`, with full outcome counters in `metrics`.

Flutter retries count each observed replay. Native retries identify repeated batches within a bounded process-local 128-entry history. History resets with process/account changes, so an absent retry count does not prove there were no earlier attempts. `observedRecoveries` counts a successful response following an observed transport failure within fifteen minutes in the same process/account, never an inferred outage duration.

`businessDelivery` measures durable mutation save to acknowledgement. `evidenceDelivery` measures persisted location capture to acknowledgement: the existing spool has no separate enqueue timestamp. Both retain timestamps across restart; future, missing or implausible clock intervals are unavailable. Histograms: <1 minute, 1-14.999 minutes, 15 minutes-5.999 hours, >=6 hours. Only locally acknowledged rows contribute. Daily maximum delay uses maximum, not sum; queue gauges remain last observations. Delivery delay can include offline time, scheduling, dependencies, validation and server work. Observation gaps remain explicit.

Existing `mobile-health.sh` commands expose these fields in daily, bucket, CSV and device-model/version reports. Missing measurements are unavailable, not zero. `correlationExamples` contains at most twenty sanitised request-ID/code pairs per day/device. Correlate IDs with API completion logs using existing service/time-window scripts. Device elapsed time minus server duration is investigative evidence, not exact network latency. Flags describe transport failures, server errors and slow successful responses without asserting their cause.

No UI, timer, alarm, wake lock, speed test or diagnostic-only connectivity request is added. Classifications do not change authentication, retry timing, queue ordering or business validation. Full unplugged paired field runs and hotspot tests with a test account/backend remain necessary before battery or end-user latency claims.

Read-only snapshots can be captured before and after each journey:

```powershell
powershell -File scripts/mobile/diagnostics-baseline.ps1 -Serial DEVICE_SERIAL -Label disabled-before
powershell -File scripts/mobile/diagnostics-baseline.ps1 -Serial DEVICE_SERIAL -Label disabled-after
```

The script neither resets Android battery statistics nor simulates unplugging. Keep elapsed windows comparable and account for cumulative counters.

Use the same build with diagnostics disabled/enabled, alternate run order, and perform at least three pairs. Keep brightness, workload, network, charging and battery conditions comparable. Use a test account/backend for generated activity. Do not clear app storage, revoke credentials or alter production plans.

Test cold start/navigation, stationary screen-off tracking, a repeated journey, weak GPS, hotspot with internet lost/restored, queued checkout, process restart, account switching and idle without tracking. Use an unplugged profile/release-like build for battery comparisons; USB charging invalidates discharge conclusions. Use short Android system traces and battery statistics; power rails may be unavailable on Samsung.

Acceptance: no diagnostics-attributable crash/ANR, no extra location requests or wake-ups, no lost or duplicate business operations, exact idempotent diagnostics receipts, bounded storage/payloads, automatic eventual delivery, event enqueue p95 under 1 ms and screen/visit-save p95 regression at most 5%. Measure collection work separately. Noise-level battery differences are inconclusive. Do not claim an improvement from automated tests alone.

## Rollback

```bash
bash scripts/ops/mobile-diagnostics-policy.sh --tenant TENANT_ID --disable --apply
```

Disable reaches devices on the next successful profile refresh. Offline devices retain the last bounded policy. Server ingestion rejects disabled users; clients back off without auth side effects. Buffers expire normally. Restore the previous app image if needed; additive tables can remain. Never delete business queues for diagnostic recovery.

## Implementation validation record - 29 October 2026

- API production build/typecheck, Prisma generation/schema validation and seven focused API/report tests passed.
- Focused Flutter unit tests passed (disabled policy, captured ownership, native/storage failure isolation).
- Targeted Flutter static analysis passed; the Android collector compiled against Android/Flutter SDKs.
- Installed and ran the native integration test on Samsung SM-X216B, Android 15. Sampling-once behaviour, the 20-example cap, employee isolation, exact acknowledgements and upload lease exclusion passed. Repeated after moving the bridge into an automatically registered local plugin; passed again.
- Installed the normal debug app and verified its sign-in screen. No employee login or production business activity was generated. Production ingestion/pilot settings and migrations have not been applied remotely.
- Still required before expanding the pilot: representative authenticated server delivery after deployment, restart/offline journey scenarios and three unplugged paired battery/performance runs. The connected tablet was charging, so these checks establish functionality, not battery neutrality or improvement.

The final normal debug APK was installed over the test build and opened to sign-in on the Samsung. Android Activity cold-launch timings were approximately 5.8-6.0 seconds in debug/first-install conditions; these are not a profile-mode performance acceptance result. No release bundle was generated.

### Passive connection extension validation - 29 October 2026

- Ten API/report tests passed, including optional/legacy schemas, bounded labels, oversized requests and daily/version aggregation.
- Twenty-one focused Flutter diagnostics/authentication/rate-limit tests passed. A 401 -> 429 -> success replay produced exactly three attempts and two retries. Cancelled, stale and local preflight failures were excluded.
- Focused analysis of eight changed Flutter files passed. Two native Android classification/delivery tests passed.
- Samsung native integration passed: transport aggregates, deduplicated transitions, observed recovery, delivery maxima, existing sampling/example caps, ownership and exact acknowledgements. The first run failed to connect its debugger before tests; rerunning with `--disable-dds` passed.
- Device tests used synthetic local diagnostics records without employee login, GPS or business API requests. Full authenticated hotspot, offline replay and paired screen/battery comparisons remain unperformed; no claim of zero overhead is made.
