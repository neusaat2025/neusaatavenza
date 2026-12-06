CREATE TABLE "CoachKnowledgeCard" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "productId" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en-IN',
    "title" TEXT NOT NULL,
    "approvedMessages" TEXT[],
    "objectionResponses" JSONB NOT NULL DEFAULT '{}',
    "prohibitedClaims" TEXT[],
    "sourceVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "approvedById" TEXT,
    "effectiveAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CoachKnowledgeCard_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CoachKnowledgeCard_tenantId_status_updatedAt_idx"
ON "CoachKnowledgeCard"("tenantId", "status", "updatedAt");

CREATE INDEX "CoachKnowledgeCard_tenantId_productId_idx"
ON "CoachKnowledgeCard"("tenantId", "productId");

ALTER TABLE "CoachKnowledgeCard"
ADD CONSTRAINT "CoachKnowledgeCard_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CoachKnowledgeCard"
ADD CONSTRAINT "CoachKnowledgeCard_productId_fkey"
FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
