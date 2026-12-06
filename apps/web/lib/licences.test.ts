import { describe, expect, it } from "vitest";
import { VALIDITY, VALIDITY_LABEL, expiryText } from "./licences";

describe("licences", () => {
  it("says how long is left, in words", () => {
    expect([expiryText(10), expiryText(1), expiryText(0), expiryText(-1), expiryText(-30)]).toEqual([
      "Expires in 10 days", "Expires tomorrow", "Expires today", "Expired yesterday", "Expired 30 days ago",
    ]);
  });
  it("has a label for every state the server sends", () => {
    expect(VALIDITY.map((v) => VALIDITY_LABEL[v])).toEqual(["Valid", "Expiring soon", "Expired", "Switched off"]);
  });
});
