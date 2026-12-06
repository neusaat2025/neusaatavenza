// The web half of the client-field spec, which had no tests while its Dart
// mirror had thirteen.
//
// The two files are deliberate mirrors: an approver on a phone and an approver at
// a desk read the same record, and they must read it in the same order with the
// same things hidden. Until now only one side of that was pinned, so the web copy
// could drift a field at a time and nothing would say so.
//
// The rules being protected are the ones that made the review usable: machine
// columns never appear, an empty value is hidden *unless it was just emptied*,
// and the rest is grouped in a fixed order.
import { describe, expect, it } from "vitest";
import {
  changedFieldCount,
  editableClientFieldGroups,
  fieldLabel,
  groupClientFields,
  showFieldValue,
} from "./clientFields";

/** A doctor row as the API sends it: every column, most of them null. */
function doctorRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    masterVersion: 3,
    id: "ckq1234567890",
    tenantId: "tenant_1",
    code: "MGDT000001",
    salutation: "dr",
    firstName: "A",
    lastName: "Kumar",
    name: "Dr A Kumar",
    specialty: "Cardiology",
    qualification: null,
    gender: null,
    hospital: null,
    email: null,
    phone: "9876543210",
    address: null,
    street1: null,
    landmark: null,
    city: "Coimbatore",
    district: null,
    state: null,
    pincode: null,
    territory: "CBE-01",
    territoryId: "terr_1",
    division: "human",
    doctorType: "prescriber",
    tier: "B",
    latitude: 11.0168,
    longitude: 76.9558,
    dateOfBirth: null,
    createdAt: "2024-04-01T00:00:00.000Z",
    ...over,
  };
}

const keysOf = (groups: ReturnType<typeof groupClientFields>) =>
  groups.flatMap((g) => g.fields.map((f) => f.key));

const fieldFor = (groups: ReturnType<typeof groupClientFields>, key: string) =>
  groups.flatMap((g) => g.fields).find((f) => f.key === key)!;

describe("groupClientFields", () => {
  it("drops machine columns the reviewer cannot act on", () => {
    const keys = keysOf(groupClientFields(doctorRow(), doctorRow(), false));

    for (const hidden of [
      "id", "tenantId", "masterVersion", "createdAt", "territoryId",
      // Drawn on the map above, not repeated as two decimals.
      "latitude", "longitude",
      // The drawer's title.
      "name",
    ]) {
      expect(keys, hidden).not.toContain(hidden);
    }
  });

  it("drops empty values, so the list is what the record actually says", () => {
    const keys = keysOf(groupClientFields(doctorRow(), doctorRow(), false));

    expect(keys).not.toContain("qualification");
    expect(keys).not.toContain("landmark");
    expect(keys).toContain("phone");
    // The whole point: a thirty-column row reads as a handful of rows.
    expect(keys.length).toBeLessThan(15);
  });

  it("keeps an emptied field, because clearing one is a change", () => {
    const groups = groupClientFields(doctorRow({ phone: null }), doctorRow(), false);
    const phone = fieldFor(groups, "phone");

    expect(phone.changed).toBe(true);
    expect(phone.value).toBe("—");
    expect(phone.previous).toBe("9876543210");
  });

  it("marks a changed field and carries the published value with it", () => {
    const groups = groupClientFields(
      doctorRow({ city: "Erode" }),
      doctorRow({ city: "Coimbatore" }),
      false,
    );

    expect(fieldFor(groups, "city")).toMatchObject({
      changed: true,
      previous: "Coimbatore",
      value: "Erode",
    });
    expect(changedFieldCount(groups)).toBe(1);
    expect(fieldFor(groups, "phone").changed).toBe(false);
    expect(fieldFor(groups, "phone").previous).toBeNull();
  });

  it("marks nothing on a create, having nothing to differ from", () => {
    const groups = groupClientFields(doctorRow(), {}, true);
    expect(changedFieldCount(groups)).toBe(0);
    expect(groups.every((g) => g.fields.every((f) => f.previous === null))).toBe(true);
  });

  it("groups in a fixed reading order", () => {
    const titles = groupClientFields(doctorRow(), doctorRow(), false).map((g) => g.title);

    expect(titles[0]).toBe("Identity");
    expect(titles).toContain("Contact");
    expect(titles).toContain("Address");
    // Address after Contact, always — the order must not shuffle between two
    // requests for the same client type.
    expect(titles.indexOf("Address")).toBeGreaterThan(titles.indexOf("Contact"));
    // Nothing empty is titled.
    expect(groupClientFields(doctorRow(), doctorRow(), false).every((g) => g.fields.length > 0))
      .toBe(true);
  });

  it("still shows a column this file has never heard of", () => {
    const row = doctorRow({ whatsappOptIn: "yes" });
    const groups = groupClientFields(row, row, false);

    const other = groups.find((g) => g.title === "Other details")!;
    expect(other.fields[0]!.key).toBe("whatsappOptIn");
  });

  it("formats values the way a person reads them", () => {
    const row = doctorRow({
      dateOfBirth: "1975-08-14T00:00:00.000Z",
      isActive: true,
      creditLimit: 50000,
      // A number-looking string that is not a date.
      pincode: "641001",
    });
    const groups = groupClientFields(row, row, false);

    expect(fieldFor(groups, "dateOfBirth").value).toContain("1975");
    expect(fieldFor(groups, "dateOfBirth").value).not.toContain("T");
    expect(fieldFor(groups, "isActive").value).toBe("Yes");
    expect(fieldFor(groups, "isActive").label).toBe("Active");
    expect(fieldFor(groups, "pincode").value).toBe("641001");
  });
});

describe("editableClientFieldGroups", () => {
  it("offers the name, which the review shows as its title", () => {
    const groups = editableClientFieldGroups(doctorRow());
    expect(groups[0]!.title).toBe("Identity");
    expect(groups[0]!.keys[0]).toBe("name");
  });

  it("keeps empty fields, since a returned request is missing something", () => {
    const keys = editableClientFieldGroups(doctorRow()).flatMap((g) => g.keys);
    expect(keys).toContain("qualification");
    expect(keys).toContain("landmark");
  });

  it("refuses to put a text field on a machine column", () => {
    const keys = editableClientFieldGroups(doctorRow()).flatMap((g) => g.keys);

    for (const off of [
      "id", "tenantId", "masterVersion", "createdAt",
      // Generated, not typed.
      "code",
      // Picked on a map.
      "latitude", "longitude",
      // Has its own picker.
      "territoryId",
    ]) {
      expect(keys, off).not.toContain(off);
    }
  });
});

describe("showFieldValue", () => {
  it("reads an absent value as an em dash", () => {
    for (const empty of [null, undefined, ""]) {
      expect(showFieldValue(empty)).toBe("—");
    }
  });

  it("reads booleans as words", () => {
    expect(showFieldValue(true)).toBe("Yes");
    expect(showFieldValue(false)).toBe("No");
  });

  it("formats an ISO timestamp but leaves other digits alone", () => {
    expect(showFieldValue("2026-04-01T00:00:00.000Z")).not.toContain("T");
    expect(showFieldValue("641001")).toBe("641001");
    expect(showFieldValue("33ABCDE1234F1Z5")).toBe("33ABCDE1234F1Z5");
  });
});

describe("fieldLabel", () => {
  it("spells out the ones worth spelling out", () => {
    expect(fieldLabel("gstNo")).toBe("GST no.");
    expect(fieldLabel("dlNo")).toBe("Drug licence no.");
    expect(fieldLabel("isActive")).toBe("Active");
  });

  it("splits camel case for everything else", () => {
    expect(fieldLabel("whatsappOptIn")).toBe("Whatsapp Opt In");
    expect(fieldLabel("city")).toBe("City");
  });
});
