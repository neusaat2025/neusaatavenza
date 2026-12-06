-- Keep the status transition separate from the data migration. PostgreSQL does
-- not allow a newly added enum value to be used safely until this transaction
-- has committed.
ALTER TYPE "DcrStatus" ADD VALUE IF NOT EXISTS 'not_required';
