-- Give every org tree a head office to hang from.
--
-- `OrgUnitType` has carried `hq` since the tree was created, and nothing has
-- ever written one: zones are the roots, so "HQ -> zone -> region -> area" is
-- missing its top level in every tenant. That matters beyond tidiness -- the
-- rollup endpoint answers for one unit and its subtree, so with no single root
-- there is no unit that answers for the whole company, and a tenant with two
-- zones has two disconnected trees rather than one.
--
-- Data-only and idempotent: it touches nothing in a tenant that already has an
-- `hq`, and nothing in a tenant with no org units at all (there is no tree to
-- root). Safe to re-run.

-- 1. One head office per tenant that has a tree but no root of its own.
INSERT INTO "OrgUnit" ("id", "tenantId", "name", "type", "parentId", "createdAt")
SELECT
  gen_random_uuid()::text,
  t."id",
  -- Named after the company, because this unit *is* the company at the top of
  -- the tree. A generic "HQ" reads as a placeholder in a list of real places.
  COALESCE(NULLIF(t."name", ''), 'Head Office'),
  'hq'::"OrgUnitType",
  NULL,
  CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE EXISTS (SELECT 1 FROM "OrgUnit" u WHERE u."tenantId" = t."id")
  AND NOT EXISTS (SELECT 1 FROM "OrgUnit" u WHERE u."tenantId" = t."id" AND u."type" = 'hq');

-- 2. Reparent each tenant's existing roots under it.
--
-- Only rows that are roots *and* are not the head office itself, so re-running
-- cannot make the hq its own parent. A non-zone root (an orphaned region, say)
-- is deliberately included: leaving it detached would keep its territories
-- unreachable from the top, which is the failure this whole change is about.
UPDATE "OrgUnit" child
SET "parentId" = hq."id"
FROM "OrgUnit" hq
WHERE hq."type" = 'hq'
  AND hq."tenantId" = child."tenantId"
  AND child."parentId" IS NULL
  AND child."id" <> hq."id";
