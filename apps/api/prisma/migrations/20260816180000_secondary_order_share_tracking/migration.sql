-- Share ledger for secondary orders, mirroring `Order`'s.
--
-- Every operation here widens: three nullable columns and one index. No
-- existing row changes, no column becomes stricter, and an API still running
-- the previous build keeps working against this schema unchanged — so this can
-- be applied before the code that reads it.

ALTER TABLE "SecondaryOrder" ADD COLUMN IF NOT EXISTS "lastSharedAt"     TIMESTAMP(3);
ALTER TABLE "SecondaryOrder" ADD COLUMN IF NOT EXISTS "lastSharedStatus" "SecondaryOrderStatus";
ALTER TABLE "SecondaryOrder" ADD COLUMN IF NOT EXISTS "lastSharedVia"    TEXT;

-- Serves the "who is still owed an update" filter, which pairs the tenant with
-- the status that was last communicated.
CREATE INDEX IF NOT EXISTS "SecondaryOrder_tenantId_lastSharedStatus_idx"
  ON "SecondaryOrder"("tenantId", "lastSharedStatus");
