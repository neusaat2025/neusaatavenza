# Mobile startup performance correction

The connected Samsung SM-X216B showed 12–18 second startup requests and a
21.8 second profile refresh. A 31-second startup window contained 961 keystore
operations for the app UID. Public health requests from that tablet took about
1.21 seconds on a new connection and 0.31 seconds on reused connections.
These observations identify significant client overhead, not the cause of every
slow production endpoint.

## Changes

- Each Flutter engine shares one immutable session snapshot. A non-secret SQLite
  version detects another engine's credential changes. Secure reads are shared
  during restoration and avoided for unchanged normal requests.
- Credential writes retain the existing secure envelope. A committed intent
  precedes the write; SQL publication increments the version. Readers recover
  interrupted writes under the same transaction lock. No token enters SQLite.
- Profile, permissions and FCM registration share concurrent operations;
  unchanged profiles do not rewrite secure storage or rebuild authentication.
- Dashboard, Daily Plan, products, sample inventory/budgets/stock, Tour Plans,
  Doctor options and Chemist directories display user-scoped disk copies and
  refresh asynchronously. Explicit refreshes prefer the server. Existing generic
  module caches (including Farms/Stockists) retain their presentation and gain
  automatic loading recovery and stale-session checks.
- Transient cache refresh failures preserve content and retry while foregrounded,
  including recovery without a Wi-Fi transport change. Permission/authentication
  rejection removes the affected cached presentation. Server mutation validation
  remains authoritative.
- Inbox polling stops while backgrounded; overlapping companion loads are shared.

## Deployment and compatibility

This is a mobile update. No server deployment or PostgreSQL migration is needed.
The local SQLite schema advances from 15 to 16, adding only a version row and
mutation-intent table. Existing secure keys, cached records and pending queues
remain intact. Do not clear app data to install the update. A rollback must retain
the newer local database; avoid older builds that reject schema downgrades.

## Diagnostics and acceptance

Debug/profile logs emit request IDs, auth preparation, transport plus decoding,
response validation, cached/fresh screen timings and secure-envelope read counts.
They never print credentials or response bodies. Release builds omit these logs.

Focused regression tests cover session generations, concurrent refresh, account
switching, a 20-request burst, cross-engine invalidation, interrupted secure writes,
cached rendering during blocked HTTP, background publication, permission rejection
and stale-result rejection. The journal tests use a transactional database double;
actual SQLite locking and Android keystore performance require device verification.

## Connected-tablet observations (27 October 2026)

An in-place profile APK update succeeded on the Samsung SM-X216B without clearing
app data. Two launches restored the existing session in 1,133 and 1,144 ms.
On the second cold launch Android reported 1,553 ms launch time and the Dashboard
disk read published in 45 ms after authentication restoration. Startup HTTP calls
took roughly 0.74–1.06 seconds; later requests took 0.28–0.41 seconds, with observed
auth preparation of 1–33 ms. One secure-envelope read was logged on the unchanged
second startup, instead of repeated secure reads per request.

These are startup observations, not a p95 benchmark across every menu. The first
launch had no Dashboard copy in the new cache and needed a network fetch. Real
travel, offline menu coverage, battery use and multi-user server load still need
the normal field pilot. A remaining redundant companion cancellation found in
the capture was corrected by comparing permission values instead of timestamps.
The subsequent verification build restored the session in 912 ms and loaded the
Dashboard copy in 46 ms. Its captured startup contained one permissions request,
one FCM registration and no cancelled companion requests; bootstrap took 323 ms.

On the representative tablet, measure cold restoration, warm menu navigation,
online refresh, hotspot interruption/recovery and account switching. Targets:
cached content within one second; returning-user cached startup within two seconds;
auth preparation p95 below 50 ms; no extra secure-envelope reads for a stable
20-request burst. Match `requestId` to server completion logs for residual delays.
Do not infer these physical-device targets from unit tests or APK compilation.
