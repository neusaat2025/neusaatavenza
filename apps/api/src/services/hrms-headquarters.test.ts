import { describe, expect, it } from "vitest";
import { resolveHeadquarterHead } from "./hrms-headquarters.js";

const member = (id: string, managerId: string | null = null, active = true) => ({
  id, managerId, active, headquarterId: "hq-1",
});

describe("resolveHeadquarterHead", () => {
  it("selects the only active member", () => {
    expect(resolveHeadquarterHead([member("one")])).toEqual({
      id: "one", reason: "single_member",
    });
  });

  it("selects a unique root across multiple manager levels", () => {
    expect(resolveHeadquarterHead([
      member("head"), member("manager-a", "head"), member("manager-b", "head"),
      member("rep-a", "manager-a"), member("rep-b", "manager-b"),
    ])).toEqual({ id: "head", reason: "unique_reporting_root" });
  });

  it("leaves multiple roots unresolved", () => {
    expect(resolveHeadquarterHead([member("one"), member("two")])).toEqual({
      id: null, reason: "multiple_roots",
    });
  });

  it("detects a reporting cycle", () => {
    expect(resolveHeadquarterHead([member("one", "two"), member("two", "one")])).toEqual({
      id: null, reason: "reporting_cycle",
    });
  });

  it("ignores inactive employees", () => {
    expect(resolveHeadquarterHead([member("active"), member("left", null, false)])).toEqual({
      id: "active", reason: "single_member",
    });
  });
});
