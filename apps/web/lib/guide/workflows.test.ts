import { describe, expect, it } from "vitest";
import { navSections } from "../nav";
import {
  ACTORS,
  ALL_JOURNEYS,
  AUDIENCE_ROLES,
  CHAPTERS,
  GLOSSARY,
  LOOP,
  PLAIN_ACRONYMS,
  PLATFORMS,
  chaptersFor,
  journeyById,
  journeyLanes,
  type Journey,
} from "./workflows";

/**
 * The guide is shown to clients as a description of the product. These checks
 * make it fail a test when it drifts from the app, instead of quietly going
 * out of date in front of a customer.
 */

function journeyText(j: Journey): string[] {
  return [
    j.title, j.purpose, j.outcome, j.benefit, ...j.notifies,
    ...j.steps.flatMap((s) => [s.title, s.detail, s.state ?? "", ...(s.branches ?? []).flatMap((b) => [b.label, b.result])]),
  ];
}

const allText = [
  ...CHAPTERS.flatMap((c) => [c.title, c.summary]),
  ...ALL_JOURNEYS.flatMap(journeyText),
  ...LOOP.flatMap((s) => [s.label, s.caption]),
];

describe("guide content", () => {
  it("gives every journey steps, an outcome and a benefit", () => {
    for (const j of ALL_JOURNEYS) {
      expect(j.steps.length, j.id).toBeGreaterThan(0);
      expect(j.outcome.trim(), j.id).not.toBe("");
      expect(j.benefit.trim(), j.id).not.toBe("");
    }
  });

  it("uses unique journey ids", () => {
    const ids = ALL_JOURNEYS.map((j) => j.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses only known actors and platforms", () => {
    for (const j of ALL_JOURNEYS) {
      for (const s of j.steps) {
        expect(Object.keys(ACTORS), `${j.id}: ${s.title}`).toContain(s.actor);
        expect(Object.keys(PLATFORMS), `${j.id}: ${s.title}`).toContain(s.platform);
      }
    }
  });

  it("gives every decision at least two ways out", () => {
    for (const j of ALL_JOURNEYS) {
      for (const s of j.steps) {
        if (s.branches) expect(s.branches.length, `${j.id}: ${s.title}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it("points every screen at a route that exists in the menu", () => {
    const routes = new Set(navSections.flatMap((s) => s.items.map((i) => i.href)));
    for (const j of ALL_JOURNEYS) {
      for (const s of j.steps) {
        if (s.screen) expect(routes.has(s.screen), `${j.id}: ${s.screen}`).toBe(true);
      }
    }
  });

  it("links every loop stage to a real journey", () => {
    for (const stage of LOOP) expect(journeyById(stage.journeyId), stage.id).toBeDefined();
  });

  it("explains every abbreviation it uses", () => {
    const known = new Set([...GLOSSARY.map((g) => g.term), ...PLAIN_ACRONYMS]);
    const used = new Set(allText.flatMap((t) => t.match(/\b[A-Z]{2,}\b/g) ?? []));
    const unexplained = [...used].filter((a) => !known.has(a));
    expect(unexplained).toEqual([]);
  });

  it("does not mention incentives, which are being removed from the product", () => {
    const hits = [...allText, ...GLOSSARY.flatMap((g) => [g.term, g.meaning])].filter((t) => /incentive/i.test(t));
    expect(hits).toEqual([]);
  });
});

describe("role filter", () => {
  it("shows every journey when no role is picked", () => {
    expect(chaptersFor(null).flatMap((c) => c.journeys)).toHaveLength(ALL_JOURNEYS.length);
  });

  it("leaves every audience at least one journey", () => {
    for (const role of AUDIENCE_ROLES) {
      expect(chaptersFor(role).flatMap((c) => c.journeys).length, role).toBeGreaterThan(0);
    }
  });

  it("only keeps journeys the role takes part in", () => {
    for (const role of AUDIENCE_ROLES) {
      for (const j of chaptersFor(role).flatMap((c) => c.journeys)) {
        expect(journeyLanes(j), `${role}: ${j.id}`).toContain(role);
      }
    }
  });

  it("drops chapters left empty", () => {
    for (const role of AUDIENCE_ROLES) {
      for (const c of chaptersFor(role)) expect(c.journeys.length, `${role}: ${c.id}`).toBeGreaterThan(0);
    }
  });
});
