import { describe, expect, it } from "vitest";
import { IMPORT_COLUMNS, TEMPLATE_HEADERS, toImportRows } from "./employee-import";

describe("employee import sheet", () => {
  it("maps the sheet's columns to the API's fields, skipping empty rows and empty cells", () => {
    const sheet = [
      { Name: " Anand Pillai ", Email: "anand@x.test", Access: "", "Joining date": "01/04/2024", "Reports to": "boss@x.test" },
      { Name: "", Email: "" },
      { Email: "meena@x.test", "Joining date": "2024-04-01", Department: "Accounts" },
    ];
    const { rows, lines } = toImportRows(sheet as never, [2, 3, 7]);
    expect(rows).toEqual([
      { name: "Anand Pillai", email: "anand@x.test", joiningDate: "01/04/2024", manager: "boss@x.test" },
      { email: "meena@x.test", joiningDate: "2024-04-01", department: "Accounts" },
    ]);
    expect(lines).toEqual([2, 7]);
  });

  it("covers every field the API accepts", () => {
    expect(IMPORT_COLUMNS.map(([, f]) => f).sort()).toEqual([
      "category", "dateOfBirth", "department", "designation", "division", "email", "employeeCode", "employmentType",
      "gender", "grade", "joiningDate", "manager", "minimumMonthlyWage", "name", "payBasis", "phone", "role", "workLocation",
    ]);
  });

  it("still takes sheets downloaded before the pay basis columns, and maps the new ones", () => {
    expect(TEMPLATE_HEADERS.NEUSAAT_AVENZA_EMPLOYEES_V1).toHaveLength(16);
    expect(TEMPLATE_HEADERS.NEUSAAT_AVENZA_EMPLOYEES_V2!.slice(-2)).toEqual(["Pay basis", "Minimum monthly wage"]);
    const { rows } = toImportRows([{ Email: "amit@x.test", "Pay basis": "commission", "Minimum monthly wage": "12000" }] as never, [2]);
    expect(rows).toEqual([{ email: "amit@x.test", payBasis: "commission", minimumMonthlyWage: "12000" }]);
  });
});
