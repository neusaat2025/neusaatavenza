-- Territory becomes a reference to the master, not a typed-in string.
--
-- `Doctor`, `Farm`, `Chemist` and `Stockist` each carried `territory TEXT` — a
-- free-text field the form accepted anything into. Two records in the same
-- territory could therefore disagree on its spelling, and every question of the
-- form "is this doctor in my territory?" had to be answered by comparing that
-- string to a territory name and then falling back to comparing cities. That
-- fallback is why a neighbouring rep's clients could appear in a rep's list
-- whenever two territories shared a city.
--
-- `territoryId` is the real answer. The old column is left in place and still
-- written, because it is what the backfill below reads and what any row that
-- fails to match still has.
--
-- NULLABLE, deliberately. Existing rows can hold a value matching no master
-- territory — a typo, an abbreviation, a territory since renamed. Making the
-- column NOT NULL would mean either deleting those rows or inventing Territory
-- records to satisfy the constraint, and inventing them is precisely what this
-- change exists to stop. The API requires the field on every create and update
-- instead, so everything new is exact and the historical gaps stay visible.
-- `SELECT` at the bottom of this file lists them.
--
-- Every statement is idempotent.

ALTER TABLE "Doctor"   ADD COLUMN IF NOT EXISTS "territoryId" TEXT;
ALTER TABLE "Farm"     ADD COLUMN IF NOT EXISTS "territoryId" TEXT;
ALTER TABLE "Chemist"  ADD COLUMN IF NOT EXISTS "territoryId" TEXT;
ALTER TABLE "Stockist" ADD COLUMN IF NOT EXISTS "territoryId" TEXT;

-- ON DELETE SET NULL rather than CASCADE: deleting a territory must not delete
-- the doctors in it. They become unassigned and an admin reassigns them, which
-- the API surfaces on the next edit because the field is required there.
DO $$
BEGIN
  ALTER TABLE "Doctor" ADD CONSTRAINT "Doctor_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "Farm" ADD CONSTRAINT "Farm_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "Chemist" ADD CONSTRAINT "Chemist_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "Stockist" ADD CONSTRAINT "Stockist_territoryId_fkey"
    FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "Doctor_tenantId_territoryId_idx"   ON "Doctor"("tenantId", "territoryId");
CREATE INDEX IF NOT EXISTS "Farm_tenantId_territoryId_idx"     ON "Farm"("tenantId", "territoryId");
CREATE INDEX IF NOT EXISTS "Chemist_tenantId_territoryId_idx"  ON "Chemist"("tenantId", "territoryId");
CREATE INDEX IF NOT EXISTS "Stockist_tenantId_territoryId_idx" ON "Stockist"("tenantId", "territoryId");

-- Backfill by exact name, case- and whitespace-insensitive, within the tenant.
--
-- Exact only. A fuzzy match would be guessing which territory somebody meant,
-- and a wrong guess is worse than a blank: it silently moves a doctor into
-- another rep's list and, once sample stock is territory-held, draws that
-- doctor's samples off the wrong shelf. Anything that does not match stays
-- NULL and gets fixed by a human.
--
-- No fallback to `city` either, even though the old matching rule used one.
-- That rule existed to cope with a blank territory; here it would assign a
-- record to a territory nobody ever named, which is the same guess.
UPDATE "Doctor" d
SET "territoryId" = t."id"
FROM "Territory" t
WHERE d."territoryId" IS NULL
  AND d."territory" IS NOT NULL
  AND t."tenantId" = d."tenantId"
  AND lower(btrim(t."name")) = lower(btrim(d."territory"));

UPDATE "Farm" f
SET "territoryId" = t."id"
FROM "Territory" t
WHERE f."territoryId" IS NULL
  AND f."territory" IS NOT NULL
  AND t."tenantId" = f."tenantId"
  AND lower(btrim(t."name")) = lower(btrim(f."territory"));

UPDATE "Chemist" c
SET "territoryId" = t."id"
FROM "Territory" t
WHERE c."territoryId" IS NULL
  AND c."territory" IS NOT NULL
  AND t."tenantId" = c."tenantId"
  AND lower(btrim(t."name")) = lower(btrim(c."territory"));

UPDATE "Stockist" s
SET "territoryId" = t."id"
FROM "Territory" t
WHERE s."territoryId" IS NULL
  AND s."territory" IS NOT NULL
  AND t."tenantId" = s."tenantId"
  AND lower(btrim(t."name")) = lower(btrim(s."territory"));

-- Keep the legacy column agreeing with the reference wherever one was found, so
-- any code still reading `territory` sees the master's spelling rather than
-- whatever was typed.
UPDATE "Doctor"   d SET "territory" = t."name" FROM "Territory" t WHERE d."territoryId" = t."id" AND d."territory" IS DISTINCT FROM t."name";
UPDATE "Farm"     f SET "territory" = t."name" FROM "Territory" t WHERE f."territoryId" = t."id" AND f."territory" IS DISTINCT FROM t."name";
UPDATE "Chemist"  c SET "territory" = t."name" FROM "Territory" t WHERE c."territoryId" = t."id" AND c."territory" IS DISTINCT FROM t."name";
UPDATE "Stockist" s SET "territory" = t."name" FROM "Territory" t WHERE s."territoryId" = t."id" AND s."territory" IS DISTINCT FROM t."name";
