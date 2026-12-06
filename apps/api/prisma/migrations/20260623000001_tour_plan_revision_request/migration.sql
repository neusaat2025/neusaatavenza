-- AlterEnum: add revision_requested to TourPlanStatus
ALTER TYPE "TourPlanStatus" ADD VALUE 'revision_requested';

-- AlterTable: add repRevisionNote column to TourPlan
ALTER TABLE "TourPlan" ADD COLUMN "repRevisionNote" TEXT;
