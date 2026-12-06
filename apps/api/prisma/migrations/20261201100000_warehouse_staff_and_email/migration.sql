-- AlterTable
ALTER TABLE "User" ADD COLUMN     "isWarehouseStaff" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "User_tenantId_isWarehouseStaff_idx" ON "User"("tenantId", "isWarehouseStaff");


-- Email addresses are now stored trimmed and in lower case. Update existing rows,
-- but leave any address that would clash with another account: sign-in still
-- finds those exactly as saved. Two rows that clash only with each other are
-- both left alone.
UPDATE "User" u
SET "email" = lower(btrim(u."email"))
WHERE u."email" <> lower(btrim(u."email"))
  AND NOT EXISTS (
    SELECT 1 FROM "User" o
    WHERE o."id" <> u."id" AND lower(btrim(o."email")) = lower(btrim(u."email"))
  );
