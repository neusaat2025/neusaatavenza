import cron from "node-cron";
import { sendRenewalReminders } from "../services/platform/renewal-reminders.js";

/**
 * Plan-renewal reminders, every morning at 09:00 India time, and once at start
 * so a worker that was down at 09:00 catches up. Each reminder is recorded
 * before it is sent, so the extra run never sends one twice.
 */
export function startRenewalWorker() {
  let pending: Promise<unknown> | null = null;
  const run = () => {
    pending ??= sendRenewalReminders()
      .then((sent) => { if (sent.length) console.info(`[renewal] ${sent.length} reminder(s) sent`); })
      .catch((err) => console.warn("[renewal] run failed:", (err as Error).message))
      .finally(() => { pending = null; });
  };
  const task = cron.schedule("0 9 * * *", run, { timezone: "Asia/Kolkata" });
  run();
  return { name: "renewal", close: async () => { task.stop(); await pending; } };
}
