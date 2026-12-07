/**
 * Worker bootstrap. Run via `pnpm --filter api dev:workers`.
 * Connects to Redis and registers AI insights, notifications, and audit log workers.
 */
import "dotenv/config";
import { startHrmsAutomationWorker } from './hrms-automation.worker.js';
import { startAiInsightsWorker } from "./ai-insights.worker.js";
import { startNotificationsWorker } from "./notifications.worker.js";
import { startAuditWorker } from "./audit.worker.js";
import { startReportsWorker } from "./report-generator.worker.js";
import { startVisitPredictionWorker } from "./visit-prediction.worker.js";
import { startChurnPredictionWorker } from "./churn-prediction.worker.js";
import { startCoachingWorker } from "./coaching.worker.js";
import { startCleanupWorker } from "./cleanup.worker.js";
import { startHrmsPayrollWorker } from "./hrms-payroll.worker.js";
import { startFieldAttendanceWorker } from "./field-attendance.worker.js";
import { startRenewalWorker } from "./renewal.worker.js";
import { demoCompanyEnabled, startDemoResetWorker } from "./demo-reset.worker.js";
import { observeWorkers, workerLog } from "../observability/worker.js";
import { enforceProductionConfig } from "../lib/production-config.js";

enforceProductionConfig("workers");

const workers = [
  startHrmsAutomationWorker(),
  startAiInsightsWorker(),
  startNotificationsWorker(),
  startAuditWorker(),
  startReportsWorker(),
  startVisitPredictionWorker(),
  startChurnPredictionWorker(),
  startCoachingWorker(),
  startCleanupWorker(),
  startHrmsPayrollWorker(),
  startFieldAttendanceWorker(),
  startRenewalWorker(),
  // The shared demo company, rebuilt nightly; production only (DEMO_COMPANY=1).
  ...(demoCompanyEnabled() ? [startDemoResetWorker()] : []),
];

const observer = observeWorkers(workers);
let stopping = false;

const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  workerLog("info", "workers_stopping", { workers: workers.map((worker) => worker.name) });
  try {
    await observer.close();
    await Promise.all(workers.map((worker) => worker.close()));
    workerLog("info", "workers_stopped");
    process.exit(0);
  } catch (error) {
    workerLog("error", "workers_shutdown_failed", { error: (error as Error).message });
    process.exit(1);
  }
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
