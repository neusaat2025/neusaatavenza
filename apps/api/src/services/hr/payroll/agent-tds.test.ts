import { describe, expect, it } from "vitest";
import { AGENT_TDS_DEFAULTS, agentTds, financialYearOf, readAgentTds } from "./agent-tds.js";

const withPan = (gross: number, priorGross = 0, priorTds = 0) => agentTds({ gross, priorGross, priorTds, panOnFile: true, settings: AGENT_TDS_DEFAULTS });

describe("TDS on an agent's commission (s.194H)", () => {
  it("takes nothing while the year's total stays within the threshold", () => {
    expect(withPan(10000, 5000)).toEqual({ rate: 2, tds: 0, net: 10000 });
    // Exactly the threshold does not exceed it.
    expect(withPan(5000, 15000)).toEqual({ rate: 2, tds: 0, net: 5000 });
  });

  it("once the year's total passes the threshold, takes TDS on the whole year, catching up the earlier amounts", () => {
    expect(withPan(10000, 15000)).toEqual({ rate: 2, tds: 500, net: 9500 });
    // Later payouts pay only the year's TDS not yet taken.
    expect(withPan(5000, 25000, 500)).toEqual({ rate: 2, tds: 100, net: 4900 });
  });

  it("takes 20% without a PAN", () => {
    expect(agentTds({ gross: 25000, priorGross: 0, priorTds: 0, panOnFile: false, settings: AGENT_TDS_DEFAULTS })).toEqual({ rate: 20, tds: 5000, net: 20000 });
  });

  it("rounds TDS to the rupee", () => {
    expect(withPan(20001)).toEqual({ rate: 2, tds: 400, net: 19601 });
    expect(withPan(20025)).toEqual({ rate: 2, tds: 401, net: 19624 });
  });

  it("never takes more than the payout; the rest is caught up later", () => {
    const r = agentTds({ gross: 1000, priorGross: 100000, priorTds: 2000, panOnFile: false, settings: AGENT_TDS_DEFAULTS });
    expect(r).toEqual({ rate: 20, tds: 1000, net: 0 });
  });

  it("never gives back TDS already taken", () => {
    // PAN added after 20% was taken: 2% of the year is less than what was taken.
    expect(withPan(1000, 30000, 6000)).toEqual({ rate: 2, tds: 0, net: 1000 });
  });

  it("uses the company's rates and threshold", () => {
    const settings = { ...AGENT_TDS_DEFAULTS, rateWithPan: 5, yearThreshold: 15000 };
    expect(agentTds({ gross: 16000, priorGross: 0, priorTds: 0, panOnFile: true, settings })).toEqual({ rate: 5, tds: 800, net: 15200 });
  });

  it("works out the financial year from April", () => {
    expect(financialYearOf("2026-03-31")).toBe(2025);
    expect(financialYearOf("2026-04-01")).toBe(2026);
  });

  it("reads the company setting, falling back to the defaults", () => {
    expect(readAgentTds(null)).toEqual(AGENT_TDS_DEFAULTS);
    expect(readAgentTds({ agentTds: { rateWithPan: 1, rateWithoutPan: 20, yearThreshold: 20000, section: "393(1)" } })).toMatchObject({ rateWithPan: 1, section: "393(1)" });
    expect(readAgentTds({ agentTds: { rateWithPan: "x" } })).toEqual(AGENT_TDS_DEFAULTS);
  });
});
