import { Worker, type Job } from "bullmq";
import { writeAudit } from "../lib/audit-write.js";
import { redisConnection, type AuditPayload } from "../queues.js";

export function startAuditWorker(): Worker {
  const worker = new Worker(
    "audit",
    async (job: Job<AuditPayload>) => {
      await writeAudit(job.data);
    },
    { connection: redisConnection, concurrency: 4 },
  );

  worker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.warn(`[audit] job ${job?.id} failed:`, err.message);
  });

  return worker;
}
