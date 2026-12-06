ALTER TABLE "Notification" ADD COLUMN "subjectUserId" TEXT;
ALTER TABLE "Notification" ADD COLUMN "recipientBasis" TEXT;

CREATE INDEX "Notification_tenantId_subjectUserId_idx" ON "Notification"("tenantId", "subjectUserId");
