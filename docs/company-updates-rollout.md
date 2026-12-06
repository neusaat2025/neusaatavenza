# Company Updates rollout

The existing `/notices` destination now uses the Company Updates feed. Legacy announcement list/CRUD endpoints remain available. Historical manager-authored notices remain readable; only tenant Admin/Super Admin accounts may now publish or moderate.

## Deployment

1. Back up the database. Deploy migration `20260926150000_company_updates` with `prisma migrate deploy` and regenerate Prisma Client. This migration adds publication metadata, private attachments, reads, likes, comments and a delivery outbox. Existing notices become revision 1 without generating delivery records or historical pushes.
2. Deploy the API and notification worker together. The existing minute-based canonical-notification job drains publication deliveries in 200-recipient batches. Recipient rows have a unique tenant/user/deduplication key. Delivery failures resume from the persisted cursor. Cleanup deletes unattached uploads older than 24 hours.
3. Deploy web and release the coordinated Flutter build. Do not release the clients before the new feed APIs are available.
4. Smoke-test publishing to Everyone, warehouse reading/participation, exact-post notifications, silent corrections, explicit updates, and read synchronization on two devices.

Private storage must be configured. Media tickets are valid for five minutes and use a purpose-bound HMAC derived from the configured server signing key (HS256 or RSA private key). They are not API authentication tokens. Every file request rechecks account, tenant, post and audience visibility. Video responses support byte ranges. No public storage ACL is introduced.

## Operational checks

- Monitor uncompleted `AnnouncementPublication` records and notification push retries with `sourceType = announcement`.
- Notification `sourceEntityId` identifies the publication delivery, while its deep link identifies the post. Do not rewrite it to the publication ID.
- Publishing actor revisions are marked read and excluded from broadcast recipients. New employees see existing eligible posts but receive no historical publication pushes.
- Compare `/announcements/feed` unread counts across web/mobile. Reading the notification bell alone must not mark posts read.
- Expiry is stored as the exclusive next IST midnight; the selected date remains valid throughout that calendar day. Archived/expired posts retain discussion but reject new likes/comments.
- Review attachment-ticket, storage, upload-size and abandoned-cleanup failures.

## Verification before production release

Focused API unit/route tests cover policy, authorization, expiry, reads, publishing retries, participation, and outbox fan-out. Flutter tests cover feed state, IST, navigation, warehouse access and legacy compatibility. Type-check API/web and analyze Flutter.

Still perform a staging smoke test with PostgreSQL, private object storage and real FCM devices: concurrent publish/read, large MP4 range seeking after ticket renewal, Android/iOS cold starts, file opening on devices, and multi-page feed behavior. These external-service behaviors are not established by mocked unit tests.

Rollback the clients/API if necessary but retain the additive tables and data. Do not drop read receipts, discussions, or delivery history as part of a rollback.
