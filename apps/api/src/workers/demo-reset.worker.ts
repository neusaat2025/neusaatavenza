import cron from "node-cron";
import { prisma } from "../db.js";
import { buildDemoCompany, demoPassword, findDemoCompany, resetDemoCompany } from "../services/demo/build-demo-company.js";

export { demoCompanyEnabled } from "../services/demo/build-demo-company.js";

/**
 * Rebuilds the demo company every night at 02:30 India time, undoing whatever
 * visitors changed. On start it only builds the demo if it is missing, so a
 * restart never wipes it in the middle of a demo.
 */
export function startDemoResetWorker() {
  let pending: Promise<unknown> | null = null;
  const log = (m: string) => console.info(m);
  const run = (rebuild: boolean) => {
    pending ??= (async () => {
      if (!rebuild && (await findDemoCompany(prisma))) return;
      await (rebuild ? resetDemoCompany : buildDemoCompany)(prisma, demoPassword(), log);
    })()
      .catch((err) => console.warn("[demo] reset failed:", (err as Error).message))
      .finally(() => { pending = null; });
  };
  const task = cron.schedule("30 2 * * *", () => run(true), { timezone: "Asia/Kolkata" });
  run(false);
  return { name: "demo-reset", close: async () => { task.stop(); await pending; } };
}
