-- The fallback code prefix for doctors, chemists, stockists, farms and order
-- numbers changes from the old "MG" to "AV". Companies created from the
-- console always have their own prefix; any older company without one keeps
-- "MG", so the codes it already issued and the next ones stay in one series.
UPDATE "Tenant"
SET "settings" = COALESCE("settings", '{}'::jsonb) || '{"codePrefix":"MG"}'::jsonb
WHERE "settings" IS NULL
   OR (jsonb_typeof("settings") = 'object' AND NOT ("settings" ? 'codePrefix'));
