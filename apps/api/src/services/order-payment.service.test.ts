import { describe, expect, it } from "vitest";
import { splitOrderPayment } from "./order-payment.service.js";

describe("primary-order payment allocation", () => {
  it("applies a partial receipt without creating credit", () => {
    expect(splitOrderPayment(40, 100)).toEqual({ appliedAmount: 40, creditAmount: 0, remainingOutstanding: 60 });
  });

  it("settles the order and places only the excess in Stockist credit", () => {
    expect(splitOrderPayment(125, 100)).toEqual({ appliedAmount: 100, creditAmount: 25, remainingOutstanding: 0 });
  });

  it("never creates a negative outstanding balance", () => {
    expect(splitOrderPayment(25, 0)).toEqual({ appliedAmount: 0, creditAmount: 25, remainingOutstanding: 0 });
  });
});
