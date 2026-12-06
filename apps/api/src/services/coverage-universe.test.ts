// Which entities belong to a rep's territory.
//
// This is the rule that replaced "everyone I have visited in the last 90 days".
// It is worth testing on its own because it decides the *denominator* of every
// coverage figure: get it wrong and each number is individually plausible while
// the whole module lies.
import { describe, expect, it } from "vitest";

import {
  activeWhere,
  territoryMatchWhere,
  COVERAGE_ENTITIES,
  VISIT_FK,
} from "./coverage-universe.service.js";

const T = { ids: ["ter_1"], names: ["Chennai South"], cities: ["Chennai"], count: 1 };

describe("territory matching", () => {
  it("matches on the territory reference", () => {
    // The exact clause. Every record created or edited since the territory
    // master became mandatory carries a `territoryId`.
    expect(territoryMatchWhere(T)).toMatchObject({
      OR: expect.arrayContaining([{ territoryId: { in: ["ter_1"] } }]),
    });
  });

  // These two used to assert the legacy clauses: a match on the free-text
  // `territory` string, and a fallback to `city`, both guarded on a null
  // `territoryId`. Both were removed from the rule deliberately, so the tests
  // are inverted rather than deleted — the point worth pinning is that the
  // strings cannot come back without something failing, since a string match is
  // exactly the kind of convenience that gets re-added to fix one stale row.
  it("does not match a free-text territory, even where the reference is null", () => {
    // Two spellings of one territory read as two; one spelling shared by two
    // territories reads as one. A row the backfill could not match belongs to
    // nobody until an admin gives it a territory.
    const clause = territoryMatchWhere(T).OR as Record<string, unknown>[];
    expect(JSON.stringify(clause)).not.toContain("Chennai South");
    expect(clause.some((c) => "territory" in c || "AND" in c)).toBe(false);
  });

  it("does not fall back to city", () => {
    // Two territories in one city — the common case, not the edge one — would
    // pull each other's clients into both denominators.
    const clause = territoryMatchWhere(T).OR as Record<string, unknown>[];
    expect(JSON.stringify(clause)).not.toContain("city");
    expect(clause).toEqual([{ territoryId: { in: ["ter_1"] } }]);
  });

  it("never matches everything when the rep has no territory", () => {
    // An empty `where` would hand one rep the entire tenant as their universe.
    expect(territoryMatchWhere({ ids: [], names: [], cities: [], count: 0 }))
      .toEqual({ id: { in: [] } });
  });

  it("carries every territory a rep holds", () => {
    const many = territoryMatchWhere({
      ids: ["ter_1", "ter_2"],
      names: ["North", "South"],
      cities: ["Chennai", "Madurai"],
      count: 2,
    });
    expect(many.OR).toContainEqual({ territoryId: { in: ["ter_1", "ter_2"] } });
  });
});

describe("active filtering", () => {
  it("excludes inactive chemists, farms and stockists", () => {
    for (const kind of ["chemist", "farm", "stockist"] as const) {
      expect(activeWhere(kind)).toEqual({ isActive: true });
    }
  });

  it("applies no active filter to doctors, because the column does not exist", () => {
    // Stated rather than faked: `Doctor` has no `isActive`, so a doctor is
    // either present or deleted.
    expect(activeWhere("doctor")).toEqual({});
  });
});

describe("entity wiring", () => {
  it("covers all four entity kinds", () => {
    expect([...COVERAGE_ENTITIES]).toEqual(["doctor", "chemist", "farm", "stockist"]);
  });

  it("maps each kind to its own Visit column", () => {
    // A copy-paste here would silently count one entity's visits as another's.
    expect(VISIT_FK).toEqual({
      doctor: "doctorId",
      chemist: "chemistId",
      farm: "farmId",
      stockist: "stockistId",
    });
    expect(new Set(Object.values(VISIT_FK)).size).toBe(4);
  });
});
