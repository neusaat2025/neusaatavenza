-- DCRs are only needed for field-call days. Retire legacy DCRs only when an
-- immutable approved revision proves that the day was an approved non-field
-- workday. Rows without that evidence remain untouched for manual audit.
UPDATE "Dcr" AS d
SET
  status = 'not_required'::"DcrStatus",
  "currentApproverId" = NULL,
  "approverComment" = COALESCE(d."approverComment", 'Not required: approved non-field workday.'),
  "approvedById" = NULL,
  "approvedAt" = NULL,
  "autoSubmittedAt" = NULL
FROM "TourPlan" AS p
JOIN "ApprovedTourPlanRevision" AS r
  ON r."tenantId" = p."tenantId"
 AND r."tourPlanId" = p.id
 AND r.revision = p."approvedRevision"
WHERE d."tenantId" = p."tenantId"
  AND d."repId" = p."repId"
  AND p.month = to_char(d.date, 'YYYY-MM')
  AND d.status <> 'not_required'::"DcrStatus"
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(r.snapshot->'days') AS day
    WHERE day->>'date' = to_char(d.date, 'YYYY-MM-DD')
      AND day->>'workType' IN ('office', 'meeting', 'training', 'travel')
  );
