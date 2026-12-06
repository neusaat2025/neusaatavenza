-- Recording an e-detailing presentation is now a Read-level field capability.
-- MRs previously needed Write solely to reach POST /detailing/session; asset
-- administration was still denied to them by hardcoded role guards. Downgrade
-- that stored value so their effective capability remains the same when Write
-- begins granting asset creation and editing. Explicit Full grants are kept.
UPDATE "RbacPermission"
SET "access" = 'read', "updatedAt" = CURRENT_TIMESTAMP
WHERE "module" = 'detailing'
  AND "role" = 'mr'
  AND "access" = 'write';
