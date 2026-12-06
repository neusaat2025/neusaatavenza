/**
 * Turning a client record into something a person can actually review.
 *
 * A change request carries the whole database row, so `proposed` arrives with
 * around thirty keys for a doctor: primary keys, tenant ids, row versions,
 * timestamps, coordinates, and a long tail of columns that are null on most
 * records. Listed flat and unfiltered that reads as "30 fields" with the one
 * that matters somewhere inside it, which is what an approver was being asked to
 * work through.
 *
 * Three rules cut it down to what is worth reading:
 *
 * 1. **Machine columns never appear.** A cuid tells the reviewer nothing, and a
 *    coordinate pair is already drawn on the map above.
 * 2. **Empty stays hidden — unless it changed.** A doctor with no landmark does
 *    not need a row saying so. A doctor whose landmark was just *deleted* does.
 * 3. **The rest is grouped.** Contact details, address, licences and commercial
 *    terms are read as sets, so they are shown as sets, in a fixed order that
 *    does not shuffle between two requests for the same client type.
 *
 * The mirror of `apps/mobile/lib/features/clients/client_fields.dart`. Keeping
 * the grouping in one shape on both platforms is deliberate: an approver on a
 * phone and an approver on a desk are reading the same record and should be
 * reading it in the same order. Kept free of any Leaflet import so it can be
 * pulled in statically — see `clientPoint.ts` for why that matters.
 */

export interface ClientField {
  key: string;
  label: string;
  /** Display-ready. Never empty — an absent value reads as an em dash. */
  value: string;
  /** What the published record says, when this differs from it. */
  previous: string | null;
  changed: boolean;
}

export interface ClientFieldGroup {
  title: string;
  fields: ClientField[];
}

/**
 * Columns that exist for the database's benefit, not the reviewer's.
 *
 * `latitude`/`longitude` and `territoryId` are excluded because they *are* shown
 * — as the map and as `territory` respectively. Showing them twice, once as a
 * number and once as a place, invites the reader to reconcile two renderings of
 * the same fact.
 */
const HIDDEN = new Set([
  "id",
  "tenantId",
  "masterVersion",
  "createdAt",
  "updatedAt",
  "latitude",
  "longitude",
  "territoryId",
  "orgUnitId",
  "stockistId",
  // The record's name is the drawer's title.
  "name",
]);

/**
 * Columns a submitter may not type over, when editing a returned request.
 *
 * A shorter list than `HIDDEN` on purpose. The name is excluded from the
 * *review* because it is the drawer's title, but it is very much editable — a
 * misspelt clinic name is one of the commoner reasons a request comes back. The
 * code is generated, and the coordinates are picked on a map rather than typed,
 * so both stay out.
 */
const NOT_EDITABLE = new Set([
  "id",
  "tenantId",
  "masterVersion",
  "createdAt",
  "updatedAt",
  "latitude",
  "longitude",
  "territoryId",
  "orgPlacement",
  "stockistId",
  "code",
  // Nothing reads this any more; see the note in the groups above.
  "headquarter",
]);

/**
 * The reading order, by group. A key's position here decides both which group it
 * lands in and where it sits inside it.
 */
const GROUPS: Array<[string, string[]]> = [
  [
    "Identity",
    [
      // Listed so the edit form puts it first; the review's HIDDEN set still
      // keeps it out, showing it as the title instead.
      "name",
      "code",
      "salutation",
      "firstName",
      "lastName",
      "specialty",
      "qualification",
      "gender",
      "hospital",
      "ownerName",
      "contactName",
      "contactPerson",
      "designation",
    ],
  ],
  ["Contact", ["phone", "email"]],
  [
    "Address",
    [
      "address",
      "street1",
      "street2",
      "landmark",
      "taluk",
      "city",
      "district",
      "state",
      "pincode",
      "pincode",
      // `headquarter` is legacy: it was a free-text box on the doctor form and
      // is no longer collected, because the territory decides which HQ a doctor
      // rolls up to. Kept in the reading order so an older record still shows
      // what it holds — `groupClientFields` hides an empty one anyway, so a
      // record created since the change simply does not have the row.
      "headquarter",
      "territory",
      "orgPlacement",
    ],
  ],
  ["Licences", ["gstNo", "dlNo", "drugLicenseNo", "foodLicenseNo"]],
  [
    "Classification",
    ["division", "doctorType", "tier", "category", "expectedBusiness", "isActive"],
  ],
  ["Commercial terms", ["creditLimit", "creditDays", "outstandingBalance"]],
  ["Dates", ["dateOfBirth", "anniversary"]],
];

/** Human label for a column name, for the keys not worth spelling out. */
const LABELS: Record<string, string> = {
  code: "Client code",
  dlNo: "Drug licence no.",
  drugLicenseNo: "Drug licence no.",
  foodLicenseNo: "Food licence no.",
  gstNo: "GST no.",
  isActive: "Active",
  creditLimit: "Credit limit",
  creditDays: "Credit days",
  street1: "Street",
  street2: "Street (line 2)",
  doctorType: "Doctor type",
  expectedBusiness: "Expected business",
  dateOfBirth: "Date of birth",
  headquarter: "Headquarter",
  orgPlacement: "Route / Area",
};

export function fieldLabel(key: string): string {
  return (
    LABELS[key] ??
    key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (s) => s.toUpperCase())
  );
}

/** One value, as a reviewer should read it. */
export function showFieldValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") {
    // ISO timestamps only. Parsing anything date-shaped would also swallow a
    // pincode, so the shape is checked first.
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) {
        return date.toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
        });
      }
    }
    return value;
  }
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    if ("route" in object || "area" in object) {
      const unit = (raw: unknown, fallback: string) => {
        if (!raw || typeof raw !== "object") return `${fallback}: Unassigned`;
        const item = raw as { id?: string; name?: string };
        return `${fallback}: ${item.name ?? "Selected value"} (${item.id ? "Existing" : "New—created on approval"})`;
      };
      return [unit(object.route, "Route"), unit(object.area, "Area")].join(" · ");
    }
    if (typeof object.name === "string") return object.name;
    return JSON.stringify(value);
  }
  return String(value);
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === "";

/**
 * Group a request's fields for review.
 *
 * `isNew` suppresses change marking entirely: on a create there is no published
 * record to differ from, so every field being "changed" would be noise.
 */
export function groupClientFields(
  proposed: Record<string, unknown>,
  published: Record<string, unknown>,
  isNew: boolean,
): ClientFieldGroup[] {
  const differs = (key: string) =>
    !isNew && showFieldValue(published[key]) !== showFieldValue(proposed[key]);

  function build(key: string): ClientField | null {
    if (HIDDEN.has(key)) return null;
    const value = proposed[key];
    const changed = differs(key);
    // Rule 2: an empty value earns its row only by having been emptied.
    if (isEmpty(value) && !changed) return null;
    return {
      key,
      label: fieldLabel(key),
      value: showFieldValue(value),
      previous: changed ? showFieldValue(published[key]) : null,
      changed,
    };
  }

  const placed = new Set<string>();
  const out: ClientFieldGroup[] = [];

  for (const [title, keys] of GROUPS) {
    const fields: ClientField[] = [];
    for (const key of keys) {
      placed.add(key);
      if (!(key in proposed)) continue;
      const field = build(key);
      if (field) fields.push(field);
    }
    if (fields.length > 0) out.push({ title, fields });
  }

  // A column added to the schema after this file was written still has to
  // appear. Falling through to a trailing group beats silently dropping it.
  const extra: ClientField[] = [];
  for (const key of Object.keys(proposed)) {
    if (placed.has(key)) continue;
    const field = build(key);
    if (field) extra.push(field);
  }
  if (extra.length > 0) out.push({ title: "Other details", fields: extra });

  return out;
}

/** How many fields differ from the published record, across every group. */
export function changedFieldCount(groups: ClientFieldGroup[]): number {
  return groups.reduce((n, g) => n + g.fields.filter((f) => f.changed).length, 0);
}

/**
 * The fields a submitter may edit, in the same reading order as the review.
 *
 * Empty values are kept here, unlike in the review: a returned request is
 * usually returned *because* something is missing, and a field you cannot see is
 * a field you cannot fill in.
 */
export function editableClientFieldGroups(
  proposed: Record<string, unknown>,
): Array<{ title: string; keys: string[] }> {
  const placed = new Set<string>();
  const out: Array<{ title: string; keys: string[] }> = [];

  for (const [title, keys] of GROUPS) {
    const present = keys.filter((key) => {
      placed.add(key);
      return key in proposed && !NOT_EDITABLE.has(key);
    });
    if (present.length > 0) out.push({ title, keys: present });
  }

  const extra = Object.keys(proposed).filter((k) => !placed.has(k) && !NOT_EDITABLE.has(k));
  if (extra.length > 0) out.push({ title: "Other details", keys: extra });

  return out;
}
