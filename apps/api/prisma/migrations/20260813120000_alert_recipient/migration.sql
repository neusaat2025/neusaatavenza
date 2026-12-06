-- Address an alert to a person, not just a tenant.
--
-- Alerts were tenant-scoped and filtered only by role, so a tour plan submitted
-- by a rep in North territory landed in *every* manager's list. Approval is a
-- decision for the head of that rep's territory (`Territory.managerId`), and
-- routing it to everyone means either several people acting on the same plan or
-- nobody, each assuming another manager owns it.
--
-- Nullable on purpose: null keeps the previous behaviour — visible to everyone
-- in the tenant whose role sees that alert type — so existing rows and the
-- broadcast alerts that are genuinely tenant-wide are unaffected.
ALTER TABLE "Alert" ADD COLUMN IF NOT EXISTS "userId" TEXT;

DO $$ BEGIN
  ALTER TABLE "Alert" ADD CONSTRAINT "Alert_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- The unread-badge query is (tenantId, userId, isRead); without this it degrades
-- to a scan of every alert in the tenant on every poll.
CREATE INDEX IF NOT EXISTS "Alert_tenantId_userId_isRead_idx" ON "Alert"("tenantId", "userId", "isRead");
