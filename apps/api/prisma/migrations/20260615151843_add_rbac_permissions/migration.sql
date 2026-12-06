-- CreateTable
CREATE TABLE "RbacPermission" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RbacPermission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RbacPermission_tenantId_idx" ON "RbacPermission"("tenantId");

-- CreateIndex
CREATE INDEX "RbacPermission_tenantId_role_idx" ON "RbacPermission"("tenantId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "RbacPermission_tenantId_module_role_key" ON "RbacPermission"("tenantId", "module", "role");

-- AddForeignKey
ALTER TABLE "RbacPermission" ADD CONSTRAINT "RbacPermission_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
