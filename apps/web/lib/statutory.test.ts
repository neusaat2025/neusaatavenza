import { describe, expect, it } from "vitest";
import { cellText, registerFile } from "./statutory";

describe("statutory registers", () => {
  it("shows rupees with paise, days and text as they are, and a dash for nothing", () => {
    expect([cellText(123456.5, "money"), cellText(29.5, "days"), cellText("Kerala", "text"), cellText(null, "money"), cellText("", "text")])
      .toEqual(["1,23,456.50", "29.5", "Kerala", "—", "—"]);
  });
  it("names the file as the server does", () => {
    expect(registerFile({ title: "Professional tax register", period: "November 2026" }, "csv")).toBe("Professional_tax_register_November_2026.csv");
    expect(registerFile({ title: "PF register", period: "November 2026" }, "excel")).toBe("PF_register_November_2026.xlsx");
  });
});
