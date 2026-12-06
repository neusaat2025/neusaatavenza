import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STRUCTURE_CASES, structureCase } from "../../api/src/services/hr/payroll/golden/cases";
import { buildInitialAmounts, recalcPercentages, summarise, toMonthly } from "./salaryStructure";

/**
 * The salary form must show what the server saves, and what HRMS showed. This
 * copy is checked against the API's file, and against the answers from the real
 * HRMS form (apps/api/src/services/hr/payroll/golden/README.md).
 */
const payroll = new URL("../../api/src/services/hr/payroll/", import.meta.url);
const read = (url: URL) => readFileSync(url, "utf8").replace(/\r\n/g, "\n");

describe("the salary form", () => {
  it("is the same code as the API's", () => {
    const api = read(new URL("salary-structure.ts", payroll));
    const web = read(new URL("./salaryStructure.ts", import.meta.url));
    const fromApi = api.slice(api.indexOf("export interface StructureComponent"), api.indexOf("/** The components HRMS starts with. */")).trim();
    const fromWeb = web.slice(web.indexOf("// ----- copied from the API: everything below this line -----")).split("\n").slice(1).join("\n").trim();
    expect(fromApi.length).toBeGreaterThan(3000);
    expect(fromWeb).toBe(fromApi);
  });

  it("fills in and recalculates every salary as HRMS did", () => {
    const answers = JSON.parse(read(new URL("golden/answers.json", payroll))) as { structures: unknown[] };
    expect(answers.structures).toHaveLength(STRUCTURE_CASES);
    const different = answers.structures.flatMap((hrms, i) => {
      const c = structureCase(i);
      const initial = buildInitialAmounts(c.components, c.existing, c.basicSalary, c.rules);
      const changed = recalcPercentages(c.components, { ...initial, [c.change.id]: c.change.value }, c.rules);
      const ours = JSON.parse(JSON.stringify({ initial, changed, saved: toMonthly(changed) }));
      return JSON.stringify(ours) === JSON.stringify(hrms) ? [] : [i];
    });
    expect(different).toEqual([]);
  });

  it("adds up the cost to the company", () => {
    expect(summarise([{ component_type: "earning", amount: 20000 }, { component_type: "employer_contribution", amount: 1800 }]))
      .toMatchObject({ grossSalary: 20000, monthlyCtc: 21800, annualCtc: 261600 });
  });
});
