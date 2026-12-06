import { describe, expect, it } from "vitest";
import { CLIENT_IMPORT, errorReportRows, reasonFor } from "./clientImport";

describe("client import on the web", () => {
  const rows = [
    { row: 2, values: { "Chemist name *": "A", "Phone *": "9876543210" } },
    { row: 5, values: { "Chemist name *": "B", "Phone *": "123" } },
    { row: 9, values: { "Chemist name *": "C", "Phone *": "9123456780" } },
  ];

  it("returns the rows to fix with their reason, in the template's columns, in sheet order", () => {
    const report = errorReportRows(rows, [
      { row: 9, reason: "phone: already exists as MGCT000004" },
      { row: 5, reason: "Phone: must be 10 digits" },
    ]);
    expect(report).toEqual([
      { "Excel row": "5", Reason: "Phone: must be 10 digits", "Chemist name *": "B", "Phone *": "123" },
      { "Excel row": "9", Reason: "phone: already exists as MGCT000004", "Chemist name *": "C", "Phone *": "9123456780" },
    ]);
  });

  it("puts every problem of a row on one line", () => {
    expect(reasonFor({ errors: [{ column: "GST no", message: "is required" }, { column: "Phone", message: "must be 10 digits" }] }))
      .toBe("GST no: is required; Phone: must be 10 digits");
  });

  it("matches the signatures the server stamps on each template", () => {
    expect(CLIENT_IMPORT.chemist.signature).toBe("MGAVENZA_CLIENTS_CHEMIST_V2");
    expect(CLIENT_IMPORT.farm.signature).toBe("MGAVENZA_CLIENTS_FARM_V2");
  });
});
