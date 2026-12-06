import { Worker, type Job } from "bullmq";
import cron from "node-cron";
import { redisConnection, aiInsightsQueue } from "../queues.js";
import { processTenant } from "../services/ai-insights.service.js";
import { tenantsForJob } from "../services/entitlements/entitlements.service.js";

export function startAiInsightsWorker(): Worker {
  const worker = new Worker(
    "ai-insights",
    async (job: Job) => {
      const tenantId = (job.data as { tenantId?: string })?.tenantId;
      if (tenantId) {
        await processTenant(tenantId);
        return;
      }
      const tenants = await tenantsForJob("sfa.analytics");
      for (const t of tenants) {
        try { await processTenant(t.id); }
        catch (err) { console.warn(`[ai-insights] tenant ${t.id} failed:`, (err as Error).message); }
      }
    },
    { connection: redisConnection, concurrency: 1 },
  );

  worker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.warn(`[ai-insights] job ${job?.id} failed:`, err.message);
  });

  // Daily cron at 02:00 server time
  cron.schedule("0 2 * * *", () => {
    aiInsightsQueue.add("nightly", {}).catch((e) =>
      console.warn("[ai-insights] schedule failed:", (e as Error).message),
    );
  });

  return worker;
}
