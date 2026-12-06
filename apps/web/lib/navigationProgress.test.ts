import { describe, expect, it } from "vitest";
import { startsPageNavigation } from "./navigationProgress";

const here = { href: "https://avenza.example.com/reports?tab=downloads" };
const left = { button: 0 };

describe("which clicks start the top progress bar", () => {
  it("starts for a link to another page in the app", () => {
    expect(startsPageNavigation({ href: "https://avenza.example.com/dashboard" }, here, left)).toBe(true);
    expect(startsPageNavigation({ href: "/orders" }, here, left)).toBe(true);
  });

  it("does not start for a file download — the reported bug", () => {
    // What downloadReport, the Excel exports and the booking copy all click.
    expect(
      startsPageNavigation({ href: "blob:https://avenza.example.com/6f1c", download: true }, here, left),
    ).toBe(false);
    // Even without the attribute, a blob: URL never loads a page.
    expect(startsPageNavigation({ href: "blob:https://avenza.example.com/6f1c" }, here, left)).toBe(false);
    expect(startsPageNavigation({ href: "/api/files/x.pdf", download: true }, here, left)).toBe(false);
  });

  it("does not start when the page stays where it is", () => {
    expect(startsPageNavigation({ href: "/reports?tab=catalogue" }, here, left)).toBe(false);
    expect(startsPageNavigation({ href: "#top" }, here, left)).toBe(false);
    expect(startsPageNavigation({ href: "/dashboard", target: "_blank" }, here, left)).toBe(false);
    expect(startsPageNavigation({ href: "/dashboard" }, here, { button: 0, ctrlKey: true })).toBe(false);
    expect(startsPageNavigation({ href: "/dashboard" }, here, { button: 1 })).toBe(false);
  });

  it("does not start for other sites or other schemes", () => {
    expect(startsPageNavigation({ href: "https://www.openstreetmap.org/copyright" }, here, left)).toBe(false);
    expect(startsPageNavigation({ href: "mailto:help@example.com" }, here, left)).toBe(false);
    expect(startsPageNavigation({ href: "tel:+919999999999" }, here, left)).toBe(false);
  });
});
