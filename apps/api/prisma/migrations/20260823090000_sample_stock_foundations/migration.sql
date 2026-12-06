-- Foundations for territory sample stock.
--
-- No new tables yet — this is the repair pass that the stock ledger will be
-- built on. Three unrelated-looking changes with one thing in common: each is a
-- place where issuing a sample could lose data.
--
-- Every statement is idempotent, so this survives a partially-applied
-- `prisma db push` and a re-run.

-- 1. An idempotency key for offline replay.
--
-- `/mobile/sync/mutations` injects the queued mutation, waits for it to commit,
-- and only then writes its `MobileMutationReceipt`. A crash in that window
-- leaves the phone retrying a visit that already applied. Today that costs a
-- duplicate row; once a visit deducts sample stock it costs the stock twice, so
-- the write has to be idempotent on its own rather than trusting the receipt.
--
-- Nullable on purpose: visits created from the web carry no mutation id, and
-- Postgres treats NULLs as distinct in a unique index, so any number of them
-- coexist. Only replayed writes are constrained.
ALTER TABLE "Visit"
  ADD COLUMN IF NOT EXISTS "clientMutationId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Visit_tenantId_repId_clientMutationId_key"
  ON "Visit" ("tenantId", "repId", "clientMutationId");

-- 2. Indexes the sample reads have always needed.
--
-- `GET /samples/history` orders by `createdAt` and filters on `productId`, and
-- both the analytics route and the AI insights service group by `productId`.
-- The only index on `Sample` was `(tenantId, visitId)`, so every one of those
-- was a scan.
CREATE INDEX IF NOT EXISTS "Sample_tenantId_productId_createdAt_idx"
  ON "Sample" ("tenantId", "productId", "createdAt");

CREATE INDEX IF NOT EXISTS "Sample_tenantId_createdAt_idx"
  ON "Sample" ("tenantId", "createdAt");

-- 3. Repair stock that has already gone negative.
--
-- `visits.ts` decremented `Product.stock` with no `gte` guard — the only stock
-- mutation in the codebase without one — so two reps racing the last units both
-- succeeded. The guard is now in place, but rows that already went below zero
-- stay there and would make the first territory transfer refuse for the wrong
-- reason.
--
-- Floored rather than recomputed: there is no ledger to replay, so the true
-- figure is unknowable and zero is the only defensible answer. Anything that
-- was negative was wrong regardless, and a physical count is the real fix —
-- which is also why territory shelves start empty.
UPDATE "Product" SET "stock" = 0 WHERE "stock" < 0;
