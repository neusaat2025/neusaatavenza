-- Four company tables had a tenantId but no key to Tenant, so deleting a
-- company left their rows behind. Rows already pointing at a company that no
-- longer exists are removed first, then the tables cascade like the others.
DELETE FROM "DoctorPortalToken" WHERE "tenantId" NOT IN (SELECT "id" FROM "Tenant");
DELETE FROM "MobileMutationReceipt" WHERE "tenantId" NOT IN (SELECT "id" FROM "Tenant");
DELETE FROM "MobileSyncChange" WHERE "tenantId" NOT IN (SELECT "id" FROM "Tenant");
DELETE FROM "RepCoachingCard" WHERE "tenantId" NOT IN (SELECT "id" FROM "Tenant");

ALTER TABLE "DoctorPortalToken" ADD CONSTRAINT "DoctorPortalToken_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MobileMutationReceipt" ADD CONSTRAINT "MobileMutationReceipt_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MobileSyncChange" ADD CONSTRAINT "MobileSyncChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RepCoachingCard" ADD CONSTRAINT "RepCoachingCard_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
