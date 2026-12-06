-- Inventory & sample custody by HRMS department.
--
-- `HrmsIntegration.onboardDepartmentIds` already decides who is onboarded at
-- all. This is the separate question of who runs inventory and samples: members
-- of these departments gain full access to the inventory, sample, batch and
-- product modules and join the pool that fulfils an approved stock request.
--
-- Additive and empty by default, so every existing tenant keeps exactly the
-- permissions it has today until somebody chooses a department. `IF NOT EXISTS`
-- matches the pattern used by 20260908120000_hrms_org_hierarchy so a re-run is
-- harmless.

ALTER TABLE "HrmsIntegration"
  ADD COLUMN IF NOT EXISTS "custodyDepartmentIds" TEXT[] NOT NULL DEFAULT '{}';
