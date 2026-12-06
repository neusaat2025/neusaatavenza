import { Worker, type Job } from "bullmq";

import { redisConnection } from "../queues.js";
import { registerAllReports } from "../reports/definitions/index.js";
import { processReportJob, type ReportJobData } from "../reports/job.js";

/**
 * The reports queue worker.
 *
 * Replaces a hand-written builder that duplicated the query for each of ten
 * report types, five of which were unreachable because nothing ever enqueued
 * them. Everything now comes from the registry, so a report added once is
 * available on the queue as well as on the synchronous route, and neither can
 * drift from the other.
 *
 * `registerAllReports()` is called here as well as in `src/index.ts` because the
 * worker runs as its own process (`pnpm --filter api dev:workers`) and does not
 * share a module registry with the API. It is idempotent.
 */
export function startReportsWorker(): Worker {
  registerAllReports();

  const worker = new Worker<ReportJobData>(
    "reports",
    async (job: Job<ReportJobData>) => {
      await processReportJob(job.data);
    },
    // Two at a time: a report is a long database read, and a heavy one running
    // eight-wide would compete with the API for the same connection pool.
    { connection: redisConnection, concurrency: 2 },
  );

  worker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.warn(`[reports] job ${job?.id} failed:`, err.message);
  });

  return worker;
}
