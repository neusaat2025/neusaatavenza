import { describe, expect, it } from "vitest";
import { APPRAISAL_STEPS, RATING_OPTIONS, ratingText, weightTotal, type Goal } from "./appraisals";

const goal = (weightage: number) => ({ weightage }) as Goal;

describe("appraisal display", () => {
  it("keeps HRMS's six steps in order", () => {
    expect(APPRAISAL_STEPS).toEqual(["draft", "self_review", "manager_review", "hr_review", "completed", "acknowledged"]);
  });

  it("offers ratings from 0 to 5 in halves", () => {
    expect(RATING_OPTIONS[0]).toBe(0);
    expect(RATING_OPTIONS.at(-1)).toBe(5);
    expect(RATING_OPTIONS).toHaveLength(11);
    expect([ratingText(null), ratingText(4.5)]).toEqual(["—", "4.5 / 5"]);
  });

  it("adds up the goals' weightages", () => {
    expect(weightTotal([goal(60), goal(40)])).toBe(100);
    expect(weightTotal([goal(33.33), goal(33.33), goal(33.33)])).toBe(99.99);
  });
});
