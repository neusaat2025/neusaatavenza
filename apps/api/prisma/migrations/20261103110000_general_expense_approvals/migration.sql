ALTER TABLE "Expense" ADD COLUMN "approvalRoute" JSONB, ADD COLUMN "approvalHistory" JSONB, ADD COLUMN "approvalStage" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "approvalVersion" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "Expense_tenantId_currentApproverId_status_idx" ON "Expense"("tenantId","currentApproverId",status);
