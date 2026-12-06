-- Repair for a fresh database (added 2026-12-01).
--
-- `Doctor.territory` (the free-text territory kept beside `territoryId`) was
-- added with `prisma db push`, never by a migration, so
-- `20260824090000_entity_territory_fk` failed on an empty database. On a
-- database that already has the column, nothing changes.
ALTER TABLE "Doctor" ADD COLUMN IF NOT EXISTS "territory" TEXT;
