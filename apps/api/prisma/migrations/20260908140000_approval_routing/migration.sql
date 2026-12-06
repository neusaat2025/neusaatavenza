-- Route every approval to one named person, and record where it travelled.
--
-- Two independent answers to "who approves this rep's work" existed side by
-- side. The pending queue came from `User.managerId` (`repScopeWhere`), and the
-- alert about the very same event came from `User.territoryId ->
-- Territory.managerId`, inlined at eight producers. Nothing kept them in step,
-- so a manager could be notified about a tour plan that never appeared in their
-- queue, and could hold a queue item nobody had told them about.
--
-- `currentApproverId` replaces both. It is set to the submitter's immediate
-- manager when the item is submitted, and moves exactly one level up the
-- reporting line when somebody escalates instead of deciding. The queue reads
-- it; the alert reads it; they cannot disagree.
--
-- Additive and idempotent. Existing rows get null, meaning "nobody is holding
-- this" -- correct for anything already decided, and repaired for anything still
-- pending by the backfill at the bottom.

-- ---------------------------------------------------------------------------
-- Who is holding it
-- ---------------------------------------------------------------------------

ALTER TABLE "Dcr"           ADD COLUMN IF NOT EXISTS "currentApproverId" TEXT;
ALTER TABLE "Expense"       ADD COLUMN IF NOT EXISTS "currentApproverId" TEXT;
ALTER TABLE "TourPlan"      ADD COLUMN IF NOT EXISTS "currentApproverId" TEXT;
ALTER TABLE "UnlockRequest" ADD COLUMN IF NOT EXISTS "currentApproverId" TEXT;

-- Every pending queue is "what is waiting on me", so this is the column each of
-- those screens filters on.
CREATE INDEX IF NOT EXISTS "Dcr_tenantId_currentApproverId_idx"
  ON "Dcr"("tenantId", "currentApproverId");
CREATE INDEX IF NOT EXISTS "Expense_tenantId_currentApproverId_idx"
  ON "Expense"("tenantId", "currentApproverId");
CREATE INDEX IF NOT EXISTS "TourPlan_tenantId_currentApproverId_idx"
  ON "TourPlan"("tenantId", "currentApproverId");
CREATE INDEX IF NOT EXISTS "UnlockRequest_tenantId_currentApproverId_idx"
  ON "UnlockRequest"("tenantId", "currentApproverId");

-- ---------------------------------------------------------------------------
-- Where it travelled
-- ---------------------------------------------------------------------------

-- One table for all four kinds. The routing rule is identical across them, and
-- four near-identical audit tables would drift apart the first time one of them
-- gained a column.
CREATE TABLE IF NOT EXISTS "ApprovalStep" (
  "id"         TEXT         NOT NULL,
  "tenantId"   TEXT         NOT NULL,
  "entityType" TEXT         NOT NULL,
  "entityId"   TEXT         NOT NULL,
  "action"     TEXT         NOT NULL,
  "actorId"    TEXT,
  "fromUserId" TEXT,
  "toUserId"   TEXT,
  "comment"    TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApprovalStep_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ApprovalStep_tenantId_entityType_entityId_idx"
  ON "ApprovalStep"("tenantId", "entityType", "entityId");
CREATE INDEX IF NOT EXISTS "ApprovalStep_tenantId_toUserId_idx"
  ON "ApprovalStep"("tenantId", "toUserId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ApprovalStep_tenantId_fkey'
  ) THEN
    ALTER TABLE "ApprovalStep"
      ADD CONSTRAINT "ApprovalStep_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Hand the work already in flight to somebody
-- ---------------------------------------------------------------------------

-- Anything still awaiting a decision is given to its submitter's current
-- manager. Without this, every in-flight item would sit with nobody after this
-- deploys and would have to be chased by hand.
--
-- Items whose submitter has no manager are left null on purpose: there is no
-- honest answer, and inventing one would route somebody's approval to a person
-- who has no relationship to them. Those surface as unassigned rather than
-- silently landing in a stranger's queue.

UPDATE "Dcr" d
   SET "currentApproverId" = u."managerId"
  FROM "User" u
 WHERE u."id" = d."repId"
   AND d."currentApproverId" IS NULL
   AND u."managerId" IS NOT NULL
   AND d."status" = 'submitted';

UPDATE "Expense" e
   SET "currentApproverId" = u."managerId"
  FROM "User" u
 WHERE u."id" = e."repId"
   AND e."currentApproverId" IS NULL
   AND u."managerId" IS NOT NULL
   AND e."status" = 'pending';

UPDATE "TourPlan" tp
   SET "currentApproverId" = u."managerId"
  FROM "User" u
 WHERE u."id" = tp."repId"
   AND tp."currentApproverId" IS NULL
   AND u."managerId" IS NOT NULL
   AND tp."status" IN ('submitted', 'revision_requested');

UPDATE "UnlockRequest" ur
   SET "currentApproverId" = u."managerId"
  FROM "User" u
 WHERE u."id" = ur."repId"
   AND ur."currentApproverId" IS NULL
   AND u."managerId" IS NOT NULL
   AND ur."status" = 'PENDING';
