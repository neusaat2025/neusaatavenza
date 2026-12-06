// Notifications named a claim by its database id ("Your expense cmxbw41jd…")
// and its category by the stored code ("misc"). People need words.
import { describe, expect, it } from "vitest";
import { expenseCategoryLabel, expenseDescription } from "./expense-label.js";

describe("expense wording", () => {
  it("names categories in words", () => {
    expect(expenseCategoryLabel("travel_fares")).toBe("Travel tickets & fares");
    expect(expenseCategoryLabel("misc")).toBe("Other");
    expect(expenseCategoryLabel("MEALS")).toBe("Meals");
    expect(expenseCategoryLabel("toll_parking")).toBe("Toll parking");
  });

  it("describes a claim by category, amount and date, never its id", () => {
    expect(expenseDescription({ category: "misc", amount: "350.00", date: new Date("2026-12-06T00:00:00Z") }))
      .toBe("Other claim of ₹350.00 for 6 Dec 2026");
  });

  it("still reads well when fields are missing", () => {
    expect(expenseDescription({})).toBe("expense claim");
    expect(expenseDescription({ category: "meals", amount: 99 })).toBe("Meals claim of ₹99.00");
  });
});
