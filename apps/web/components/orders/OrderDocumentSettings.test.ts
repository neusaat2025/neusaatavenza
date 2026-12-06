// When the order-header form has something worth saving.
//
// The Save button used to be enabled permanently — `disabled` was only
// `save.isPending || uploading` — so "nothing to save" and "unsaved changes"
// looked exactly alike and the only way to find out was to press it. This is the
// rule that now decides, kept pure so it can be checked here rather than by
// clicking.
//
// The case worth reading twice is the logo. It saves through its own endpoint
// the moment it is chosen and is never part of this form's payload, so it must
// not register as an unsaved change — otherwise uploading a logo would leave
// Save lit up forever with nothing to send.
import { describe, expect, it } from "vitest";
import { FIELDS, headerChanged, type Header } from "./OrderDocumentSettings";

const header = (over: Partial<Header> = {}): Header => ({
  companyName: "Medigrand Pharmaceutical",
  address: "No. 156/1, Vinayagar Koil Street, Puducherry",
  gstin: "34AAFCB0930N1ZR",
  cin: "U24297TN2011PTC081348",
  phone: "+91-9488032110",
  email: "info@medigrandpharma.com",
  website: "https://medigrandpharma.com",
  ...over,
});

describe("headerChanged", () => {
  it("says nothing changed when the form matches the server", () => {
    expect(headerChanged(header(), header())).toBe(false);
  });

  it("notices an edit to any field the form submits", () => {
    // Driven off `FIELDS` so a field added to the payload without being added
    // to the comparison fails here, rather than silently never enabling Save.
    for (const key of FIELDS) {
      expect(headerChanged(header({ [key]: "something else" }), header()), key).toBe(true);
    }
  });

  it("notices a field being cleared, not only filled in", () => {
    // Emptying the GSTIN is a real decision; it must be savable.
    expect(headerChanged(header({ gstin: "" }), header())).toBe(true);
    expect(headerChanged(header({ companyName: "" }), header())).toBe(true);
  });

  it("ignores the logo, which saves on its own", () => {
    // An upload writes `logoDataUrl` into the form without touching the cached
    // header. Counting it would leave Save enabled with nothing to send.
    const saved = header();
    const afterUpload = header({ logoDataUrl: "data:image/png;base64,iVBORw0KGgo=" });
    expect(headerChanged(afterUpload, saved)).toBe(false);
  });

  it("treats a missing value and an empty one as the same", () => {
    // The server returns "" for a blank optional field; a freshly loaded form
    // may not carry the key at all. Neither is an edit.
    const sparse = { ...header(), website: undefined } as unknown as Header;
    expect(headerChanged(sparse, header({ website: "" }))).toBe(false);
  });

  it("says nothing changed before the header has loaded", () => {
    // Otherwise the button would light up on an empty form against no data,
    // and a save would wipe the real values with blanks.
    expect(headerChanged(header(), undefined)).toBe(false);
  });
});
