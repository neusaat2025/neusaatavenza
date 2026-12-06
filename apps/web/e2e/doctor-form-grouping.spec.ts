/**
 * The Add Doctor form is grouped, and the groups are in a deliberate order.
 *
 * Tester finding TC13: "In add doctor display in order like how it looks in
 * mobile. The fields are placed randomly."
 *
 * They were right, and the cause was structural: the form was a single
 * `<section>` containing seven unlabelled `grid` blocks with no headings at
 * all, so Specialty sat before the doctor's name, the map picker landed between
 * Gender and Division, and City was seven fields away from the address block it
 * belongs to.
 *
 * Mobile's `add_doctor_sheet.dart` already had a sensible shape — Identity,
 * then Address, then Classification — so that is what this mirrors, widened for
 * the desktop layout. Field ordering has no runtime behaviour, so nothing else
 * would notice it regressing.
 */
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FORM = join(__dirname, "..", "app", "(app)", "doctors", "new", "page.tsx");

/** Section legends and field labels, in the order they appear in the markup. */
function formOutline(): string[] {
  const src = readFileSync(FORM, "utf8");
  const start = src.indexOf("<form onSubmit={onSubmit}");
  const end = src.indexOf("<FormError");
  const body = src.slice(start, end);

  const outline: string[] = [];
  const token = /<legend\b[^>]*>\s*([^<]+?)\s*<\/legend>|label=\s*"([^"]+)"/g;
  for (const m of body.matchAll(token)) {
    if (m[1]) outline.push(`## ${m[1].trim()}`);
    else if (m[2]) outline.push(m[2]);
  }
  return outline;
}

test("fields are grouped, and grouped in the intended order", () => {
  expect(formOutline()).toEqual([
    "## Identity",
    "Practice type",
    "Salutation",
    "Specialty",
    "First name",
    "Last name",
    "Qualification",
    "Gender",

    "## Contact",
    "Phone",
    "Email",

    // The map picker auto-fills Address and City, so it sits with them rather
    // than three sections away under Identity, where it used to live.
    "## Practice &amp; location",
    "Hospital / clinic",
    "City",
    "Exact location",
    "Address",
    "Street address line 1",
    "Street address line 2",
    "Landmark",
    "Taluk",
    "District",
    "State",
    "Pincode",

    "## Classification &amp; assignment",
    "Doctor type",
    "Category",
    "Headquarter",
    "Territory",
    "Expected business (₹/month)",

    "## Relationship dates",
    "Birthday (optional)",
    "Anniversary (optional)",
  ]);
});

test("regrouping did not drop or duplicate a field", () => {
  const labels = formOutline().filter((entry) => !entry.startsWith("## "));
  expect(labels).toHaveLength(27);
  expect(new Set(labels).size).toBe(27);
});

test("groups are real fieldsets, so screen readers announce them", () => {
  // A styled <div> would look identical and convey nothing. The grouping is
  // the accessibility fix as much as the visual one.
  const src = readFileSync(FORM, "utf8");
  expect((src.match(/<fieldset\b/g) ?? []).length).toBe(5);
  expect((src.match(/<legend\b/g) ?? []).length).toBe(5);
});
