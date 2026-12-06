import cron from "node-cron";
import { sweepFieldAttendance } from "../services/hr/field-attendance-sweep.js";

/** Turns field days into attendance for companies that use it. Needs no HRMS connection or settings. */
export function startFieldAttendanceWorker() {
  let pending: Promise<void> | null = null;
  const run = () => {
    // A long run is never joined by a second one.
    pending ??= sweepFieldAttendance()
      .catch(() => console.warn("[field-attendance] run failed; trying again in five minutes"))
      .finally(() => { pending = null; });
  };
  const task = cron.schedule("*/5 * * * *", run);
  run();
  return { name: "field-attendance", close: async () => { task.stop(); await pending; } };
}
