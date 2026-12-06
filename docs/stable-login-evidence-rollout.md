# Stable login and evidence acknowledgement rollout

Deploy the API before the mobile update. No PostgreSQL migration or release
bundle is included. Evidence endpoints and the 100-point batch limit remain
compatible. No historical distance or stock records are rewritten.

## Changes

- Mobile credentials and profile are stored in one secure envelope. Existing
  secure keys are read on upgrade until the first envelope write. Each login
  and logout changes the session generation; rotation advances its credential
  revision. Short SQLite transactions serialise credential mutations between
  Flutter engines, independently of the network refresh lease.
- Old requests, refresh results and profile responses cannot overwrite or
  revoke a newer session. Concurrent rejected credentials clear once.
- Evidence ingestion keeps the session lock, reads existing batch sequences
  once and inserts new points in bulk. Duplicate identical sequences are
  acknowledged once. Conflicting duplicates are rejected without insertion.
- Acknowledgement waits for the database commit, not Redis. The direct cache
  connection has a 500 ms command deadline; BullMQ connection settings are
  unchanged. Concurrent tenant invalidations are coalesced.

## Diagnostics

Existing request IDs correlate `http_request` with `field_evidence_timing`
and `field_evidence_failure`. Slow evidence events include pre-handler elapsed
time, transaction acquisition, session lock, point lookup/validation/insertion,
session evidence loading, calculation, summary updates and commit timings.
Counts include submitted, stored, reused and rejected points. Coordinates,
tokens, request bodies and client names are excluded.

Post-commit events include `field_evidence_cache_timing` (debug),
`live_cache_invalidation_failed` and `field_evidence_followup_failure`.
Flutter debug output includes login, profile and refresh coordination duration.

## Pilot checks still required

Use a disposable, production-schema test database with representative full-day
sessions. Measure 100-point uploads, concurrent uploads to one session and
uploads from several employees. Target p95 < 1 second and p99 < 5 seconds;
inspect phase timings on misses. Repeat with slow/unavailable Redis. Local
mocked tests verify query counts and acknowledgement behaviour, not those
database latency targets.

On a physical tablet verify same-account relogin, account switching, token
rotation during profile loading, hotspot internet loss/recovery, screen lock
and timeout-after-commit replay. Compare automatic logout rate, evidence queue
age and latency to the baseline. The supplied production timings alone do not
identify their original bottleneck or prove a UI freeze.

Pilot mobile on a small device group before expanding. Restore the prior API
image if needed. Mobile rollback builds must understand the secure envelope
and existing local database version 15: do not install an arbitrary older binary
over an upgraded device or delete its pending queue. No production deployment
or physical-device validation was performed by this change.
