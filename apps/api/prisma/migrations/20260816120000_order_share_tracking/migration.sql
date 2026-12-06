-- Track whether the customer knows where their order stands.
--
-- Not a boolean: the question is not "was this order ever shared" but "does the
-- customer know its *current* status". Storing the status that was shared lets
-- `lastSharedStatus <> status` answer that, so an order that moves from
-- confirmed to dispatched needs sharing again with no extra bookkeeping.
--
-- Both the manual share (rep opens WhatsApp from the app) and the automatic one
-- (WhatsApp Cloud API on a status change) write these columns, so enabling the
-- API later does not lose the manual history or re-send what was already sent.
--
-- Every operation widens: three nullable columns on an existing table, no
-- constraints added and no rows rewritten. Existing orders read as "never
-- shared", which is accurate — nothing has been sent for them.

ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "lastSharedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "lastSharedStatus" "OrderStatus";
ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "lastSharedVia" TEXT;

-- The "needs an update" list is the default view of the share workflow, so the
-- comparison behind it is indexed rather than left to a sequential scan.
CREATE INDEX IF NOT EXISTS "Order_tenantId_lastSharedStatus_idx"
  ON "Order"("tenantId", "lastSharedStatus");
