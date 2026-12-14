/**
 * TDS on a commission agent's commission. Agents are not employees, so this is
 * not salary TDS: s.194H of the Income-tax Act 1961 (renumbered under the 2025
 * Act from FY 2026-27; the company sets the section printed). The rates and the
 * year's threshold change with the Finance Act, so they are company settings.
 * The company's CA confirms them.
 */
import { z } from "zod";

export const AgentTdsSettings = z.object({
  /** Percent, with a PAN on file. */
  rateWithPan: z.number().min(0).max(50),
  /** Percent, without one (s.206AA). */
  rateWithoutPan: z.number().min(0).max(50),
  /** TDS starts once the financial year's total passes this. */
  yearThreshold: z.number().min(0).max(10_000_000),
  /** As printed on the report and payout sheet. */
  section: z.string().trim().min(1).max(20),
}).strict();
export type AgentTdsSettings = z.infer<typeof AgentTdsSettings>;

/** FY 2025-26 onward: 2% with PAN, 20% without, threshold ₹20,000. */
export const AGENT_TDS_DEFAULTS: AgentTdsSettings = { rateWithPan: 2, rateWithoutPan: 20, yearThreshold: 20000, section: "194H" };

export function readAgentTds(settings: unknown): AgentTdsSettings {
  const raw = settings && typeof settings === "object" ? (settings as Record<string, unknown>).agentTds : undefined;
  const parsed = AgentTdsSettings.safeParse(raw);
  return parsed.success ? parsed.data : AGENT_TDS_DEFAULTS;
}

/** The year the Indian financial year starts in: 2026 for 2026-27. `day` is YYYY-MM-DD. */
export function financialYearOf(day: string) {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return m >= 4 ? y : y - 1;
}

/**
 * TDS on one payout. Once the year's total (earlier payouts plus this one)
 * passes the threshold, TDS is due on the whole year, so this payout takes
 * the year's TDS less what was already taken: the earlier amounts are caught
 * up. Rounded to the rupee (s.288B), never more than the payout and never a
 * refund of TDS already taken.
 */
export function agentTds(input: { gross: number; priorGross: number; priorTds: number; panOnFile: boolean; settings: AgentTdsSettings }) {
  const { gross, priorGross, priorTds, panOnFile, settings } = input;
  const rate = panOnFile ? settings.rateWithPan : settings.rateWithoutPan;
  const total = priorGross + gross;
  const due = total > settings.yearThreshold ? Math.round((total * rate) / 100) : 0;
  const tds = Math.min(gross, Math.max(0, due - priorTds));
  return { rate, tds, net: Math.round((gross - tds) * 100) / 100 };
}
