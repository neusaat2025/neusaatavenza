"use client";

import { trackClientSubmission, ClientSaveLabel } from "@/lib/clientApproval";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Building2, Cake, Heart, MapPin, Phone, Stethoscope, UserPlus } from "lucide-react";
import { createDoctor, type ClientOrgPlacementInput } from "@/lib/api";
import { SpecialtyCombobox } from "@/components/doctors/SpecialtyCombobox";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { ClientPlacementFields } from "@/components/org/ClientPlacementFields";
import { usePermStore } from "@/stores/permStore";

const LocationGeofencePicker = dynamic(
  () => import("@/components/territories/LocationGeofencePicker").then((m) => m.LocationGeofencePicker),
  { ssr: false, loading: () => <Skeleton className="h-80 w-full" /> },
);

// Mirrors the API's `client-validation.ts`.
import {
  emailError as sharedEmailError,
  phoneError as sharedPhoneError,
  sanitisePhoneInput,
} from "@/lib/fieldValidators";

const TODAY = new Date().toISOString().split("T")[0]!;

/* ---------- phone helpers ---------- */
// `sanitisePhoneInput` normalizes a full paste before applying the ten-digit cap.
/**
 * The shared rule intentionally accepts any exactly ten-digit number.
 */
function phoneError(digits: string) {
  return sharedPhoneError(digits);
}

/* ---------- date helpers ---------- */
function dateInputToApi(v: string) {
  // HTML date input gives YYYY-MM-DD — pass through
  return v || null;
}
function isValidDate(v: string) {
  if (!v) return true;
  const d = new Date(v);
  return !isNaN(d.getTime());
}

export default function NewDoctorPage() {
  const router = useRouter();
  const can = usePermStore((state) => state.can);
  // Deliberately blank rather than defaulting to "dr". A default here is the
  // form guessing on the user's behalf, and it is the first word of how this
  // person is addressed in every reminder and birthday message the system
  // sends — a wrong honorific is a small insult repeated automatically.
  const [salutation, setSalutation] = useState<"" | "mr" | "mrs" | "miss" | "dr">("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [qualification, setQualification] = useState("");
  const [gender, setGender] = useState<"" | "male" | "female" | "other">("");
  const [email, setEmail] = useState("");
  const [city, setCity] = useState("");
  const [hospital, setHospital] = useState("");
  const [address, setAddress] = useState("");
  // Structured address parts
  const [street1, setStreet1] = useState("");
  const [street2, setStreet2] = useState("");
  const [landmark, setLandmark] = useState("");
  const [taluk, setTaluk] = useState("");
  const [district, setDistrict] = useState("");
  const [stateName, setStateName] = useState("");
  const [pincode, setPincode] = useState("");
  const [territoryId, setTerritoryId] = useState("");
  const [orgPlacement, setOrgPlacement] = useState<ClientOrgPlacementInput>(null);
  const [division, setDivision] = useState<"human" | "veterinary">("human");
  const [doctorType, setDoctorType] = useState<"prescriber" | "non_prescriber">("prescriber");
  const [expectedBusiness, setExpectedBusiness] = useState("");
  const [phoneDigits, setPhoneDigits] = useState("");
  const [location, setLocation] = useState<{
    latitude: number;
    longitude: number;
    geofenceRadiusMeters: number;
    address: string;
  } | null>(null);
  const [tier, setTier] = useState<"A" | "B" | "C">("B");
  const [dateOfBirth, setDateOfBirth] = useState("");
  const [anniversary, setAnniversary] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** True while the address and city on screen are the map's, not a person's. */
  const [addressFromMap, setAddressFromMap] = useState(false);
  const [cityFromMap, setCityFromMap] = useState(false);

  const phoneTouched = phoneDigits.length > 0;
  const phoneErr = phoneTouched ? phoneError(phoneDigits) : null;
  const emailErr = email.trim() ? sharedEmailError(email) : null;

  const dobErr = dateOfBirth && dateOfBirth > TODAY ? "Birthday cannot be in the future" : null;
  const annErr = anniversary && anniversary > TODAY ? "Anniversary cannot be in the future" : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    // Keep manual entry lightweight: identity, Headquarter and a map pin are
    // the only required business data. Optional details are validated when supplied.
    const missing = ([
      [!salutation, "salutation"],
      [!firstName.trim(), "first name"],
      [!territoryId, "Headquarter"],
      [!location, "map location"],
    ] as Array<[boolean, string]>).filter(([bad]) => bad).map(([, label]) => label);
    if (missing.length > 0) {
      setError(`Required: ${missing.join(", ")}.`);
      return;
    }
    if (phoneErr) { setError(phoneErr); return; }
    if (emailErr) { setError(emailErr); return; }
    if (dobErr) { setError(dobErr); return; }
    if (annErr) { setError(annErr); return; }

    setLoading(true);
    try {
      const doctor = await createDoctor({
        validationVersion: 2,
        // Never `""` by the time this runs — the required check above returns
        // first — but narrowed explicitly, because the API takes an enum and an
        // empty string is not one of its members.
        ...(salutation ? { salutation } : {}),
        firstName: firstName.trim(),
        lastName: lastName.trim() || undefined,
        ...(specialty.trim() ? { specialty: specialty.trim() } : {}),
        qualification: qualification.trim() || undefined,
        gender: gender || undefined,
        email: email.trim() || undefined,
        city: city.trim() || undefined,
        hospital: hospital.trim() || undefined,
        address: address.trim() || undefined,
        street1: street1.trim() || undefined,
        street2: street2.trim() || undefined,
        landmark: landmark.trim() || undefined,
        taluk: taluk.trim() || undefined,
        district: district.trim() || undefined,
        state: stateName.trim() || undefined,
        pincode: pincode.trim() || undefined,
        // `headquarter` used to be sent from a free-text box here. It is gone:
        // a territory hangs off an area, an area off a region, a region off a
        // zone, a zone off the HQ, so the org tree already answers this — and a
        // typed second answer went stale the moment a territory was re-hung.
        territoryId,
        orgPlacement,
        division,
        doctorType,
        category: tier,
        expectedBusiness: expectedBusiness.trim() || undefined,
        phone: phoneDigits || undefined,
        latitude: location?.latitude,
        longitude: location?.longitude,
        geofenceRadiusMeters: location?.geofenceRadiusMeters,
        tier,
        dateOfBirth: dateInputToApi(dateOfBirth),
        anniversary: dateInputToApi(anniversary),
      });
      if (trackClientSubmission(doctor)) return;
      router.push(`/doctors?created=1&doctorId=${encodeURIComponent(doctor.id)}`);
    } catch (err) {
      setError((err as Error).message || "Unable to create doctor");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(320px,0.8fr)]">
      <section className="pr-panel p-6 lg:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold" style={{ color: "var(--pr-brand-600)" }}>
              Doctor onboarding
            </p>
            <h1 className="mt-2 pr-page-title">Add a doctor</h1>
            <p className="mt-2 text-sm max-w-2xl leading-6" style={{ color: "var(--pr-text-secondary)" }}>
              Create a new HCP record so the team can plan visits, track coverage, and build the relationship history.
            </p>
          </div>
          <div className="hidden sm:flex h-10 w-10 items-center justify-center rounded-lg" style={{ background: "var(--pr-brand-50)", color: "var(--pr-brand-600)" }}>
            <UserPlus size={22} />
          </div>
        </div>

        <form onSubmit={onSubmit} className="mt-8 space-y-7">
          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold mb-3" style={{ color: "var(--pr-brand-600)" }}>
              Identity
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Practice type" htmlFor="doctor-division" required>
                <select
                  id="doctor-division"
                  value={division}
                  onChange={(e) => {
                    setDivision(e.target.value as "human" | "veterinary");
                    setSpecialty("");
                  }}
                  className="pr-input"
                  required
                >
                  <option value="human">Human medicine</option>
                  <option value="veterinary">Veterinary medicine</option>
                </select>
              </Field>

              <Field label="Salutation" required htmlFor="doctor-salutation">
                <select
                  id="doctor-salutation"
                  value={salutation}
                  onChange={(e) => setSalutation(e.target.value as "" | "mr" | "mrs" | "miss" | "dr")}
                  className="pr-input"
                >
                  <option value="">Select…</option>
                  <option value="dr">Dr.</option>
                  <option value="mr">Mr.</option>
                  <option value="mrs">Mrs.</option>
                  <option value="miss">Miss</option>
                </select>
              </Field>

              <Field
                label="Specialty"
                htmlFor="doctor-specialty"
                icon={<Stethoscope size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <SpecialtyCombobox
                  id="doctor-specialty"
                  value={specialty}
                  onChange={setSpecialty}
                  division={division}
                />
              </Field>

              <Field
                label="First name"
                htmlFor="doctor-first-name"
                required
                icon={<UserPlus size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <input
                  id="doctor-first-name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  placeholder="Priya"
                  className="pr-input"
                  required
                />
              </Field>

              <Field label="Last name" htmlFor="doctor-last-name">
                <input
                  id="doctor-last-name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  placeholder="Sharma"
                  className="pr-input"
                />
              </Field>

              <Field label="Qualification" htmlFor="doctor-qualification">
                <input
                  id="doctor-qualification"
                  value={qualification}
                  onChange={(e) => setQualification(e.target.value)}
                  placeholder="MBBS, MD"
                  className="pr-input"
                />
              </Field>

              <Field label="Gender" htmlFor="doctor-gender">
                <select
                  id="doctor-gender"
                  value={gender}
                  onChange={(e) => setGender(e.target.value as "" | "male" | "female" | "other")}
                  className="pr-input"
                >
                  <option value="">Not specified</option>
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                  <option value="other">Other</option>
                </select>
              </Field>
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold mb-3" style={{ color: "var(--pr-brand-600)" }}>
              Contact
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Phone"
                htmlFor="doctor-phone"
                icon={<Phone size={15} style={{ color: "var(--pr-brand-600)" }} />}
                hint="10-digit Indian mobile number"
              >
                <div>
                  <input
                    id="doctor-phone"
                    type="tel"
                    inputMode="numeric"
                    value={phoneDigits}
                    maxLength={10}
                    onChange={(e) => setPhoneDigits(sanitisePhoneInput(e.target.value))}
                    onPaste={(e) => { e.preventDefault(); setPhoneDigits(sanitisePhoneInput(e.clipboardData.getData("text"))); }}
                    placeholder="9876543210"
                    className="pr-input"
                    style={{
                      borderColor: phoneErr ? "var(--pr-danger)" : undefined,
                      outlineColor: phoneErr ? "var(--pr-danger)" : undefined,
                    }}
                  />
                  {phoneErr && (
                    <p className="mt-1 text-xs" style={{ color: "var(--pr-danger)" }}>{phoneErr}</p>
                  )}
                </div>
              </Field>

              <Field
                label="Email"
                htmlFor="doctor-email"
                error={emailErr}
                icon={<Building2 size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <input
                  id="doctor-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="doctor@example.com"
                  className={`pr-input${emailErr ? " pr-input--error" : ""}`}
                />
              </Field>
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold mb-3" style={{ color: "var(--pr-brand-600)" }}>
              Practice &amp; location
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Hospital / clinic"
                htmlFor="doctor-hospital"
                icon={<Building2 size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <input
                  id="doctor-hospital"
                  value={hospital}
                  onChange={(e) => setHospital(e.target.value)}
                  placeholder="Apollo Hospital"
                  className="pr-input"
                />
              </Field>

              <Field
                label="City"
                htmlFor="doctor-city"
                icon={<MapPin size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <input
                  id="doctor-city"
                  value={city}
                  onChange={(e) => { setCity(e.target.value); setCityFromMap(false); }}
                  placeholder="Mumbai"
                  className="pr-input"
                />
              </Field>
            </div>

              <Field
                label="Exact location"
                required
                icon={<MapPin size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <LocationGeofencePicker
                  clientKind="doctor"
                  minRadius={25}
                  onChange={(value: { latitude: number; longitude: number; geofenceRadiusMeters: number; address: string }) => {
                    setLocation(value);
                  }}
                  onResolvedMeta={(meta: { address?: string | null; city?: string | null }) => {
                    // Replace what the map wrote; never what a person typed.
                    // This used to overwrite the address unconditionally, so a
                    // carefully typed clinic address was wiped out by a nudge of
                    // the marker — and the city was only ever filled when blank,
                    // so moving the pin left the old city under the new
                    // coordinates. Both directions are handled by the two flags.
                    if (meta.address && (!address.trim() || addressFromMap)) {
                      setAddress(meta.address);
                      setAddressFromMap(true);
                    }
                    if (meta.city && (!city.trim() || cityFromMap)) {
                      setCity(meta.city);
                      setCityFromMap(true);
                    }
                  }}
                  initialLat={location?.latitude ?? null}
                  initialLng={location?.longitude ?? null}
                  initialAddress={address || undefined}
                  initialRadius={100}
                  maxRadius={5000}
                />
                <div className="mt-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  {location
                    ? `Selected coordinates: ${location.latitude.toFixed(6)}, ${location.longitude.toFixed(6)} — the address and city fill in from here, and stay editable.`
                    : "Required. Search, click the map, or drag the marker — the address and city fill in from the pin."}
                </div>
              </Field>

            <Field
              label="Address"
              htmlFor="doctor-address"
              icon={<Building2 size={15} style={{ color: "var(--pr-brand-600)" }} />}
            >
              <textarea
                id="doctor-address"
                value={address}
                onChange={(e) => { setAddress(e.target.value); setAddressFromMap(false); }}
                rows={3}
                placeholder="Clinic address or landmark"
                className="pr-textarea"
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Street address line 1" htmlFor="doctor-street1">
                <input
                  id="doctor-street1"
                  value={street1}
                  onChange={(e) => setStreet1(e.target.value)}
                  placeholder="12, MG Road"
                  className="pr-input"
                />
              </Field>

              <Field label="Street address line 2" htmlFor="doctor-street2">
                <input
                  id="doctor-street2"
                  value={street2}
                  onChange={(e) => setStreet2(e.target.value)}
                  placeholder="Near clinic complex"
                  className="pr-input"
                />
              </Field>

              <Field label="Landmark" htmlFor="doctor-landmark">
                <input
                  id="doctor-landmark"
                  value={landmark}
                  onChange={(e) => setLandmark(e.target.value)}
                  placeholder="Opposite city hospital"
                  className="pr-input"
                />
              </Field>

              <Field label="Taluk" htmlFor="doctor-taluk">
                <input
                  id="doctor-taluk"
                  value={taluk}
                  onChange={(e) => setTaluk(e.target.value)}
                  placeholder="Andheri"
                  className="pr-input"
                />
              </Field>

              <Field label="District" htmlFor="doctor-district">
                <input
                  id="doctor-district"
                  value={district}
                  onChange={(e) => setDistrict(e.target.value)}
                  placeholder="Mumbai Suburban"
                  className="pr-input"
                />
              </Field>

              <Field label="State" htmlFor="doctor-state">
                <input
                  id="doctor-state"
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  placeholder="Maharashtra"
                  className="pr-input"
                />
              </Field>

              <Field label="Pincode" htmlFor="doctor-pincode">
                <input
                  id="doctor-pincode"
                  inputMode="numeric"
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="400001"
                  className="pr-input"
                />
              </Field>
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold mb-3" style={{ color: "var(--pr-brand-600)" }}>
              Classification &amp; assignment
            </legend>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Doctor type" htmlFor="doctor-type">
                <select
                  id="doctor-type"
                  value={doctorType}
                  onChange={(e) => setDoctorType(e.target.value as "prescriber" | "non_prescriber")}
                  className="pr-input"
                >
                  <option value="prescriber">Prescriber</option>
                  <option value="non_prescriber">Non-prescriber</option>
                </select>
              </Field>

              <Field label="Category" htmlFor="doctor-tier">
                <select
                  id="doctor-tier"
                  value={tier}
                  onChange={(e) => setTier(e.target.value as "A" | "B" | "C")}
                  className="pr-input"
                >
                  <option value="A">A — Key account</option>
                  <option value="B">B — Growth</option>
                  <option value="C">C — Coverage</option>
                </select>
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              {/* The Headquarter box used to sit here. Territory now answers
                  for it: a territory hangs off an area, an area off a region, a
                  region off a zone, a zone off the HQ. Two boxes for one fact
                  eventually disagree, and the typed one always lost — spelt
                  three ways, blank on most rows, and never updated when a
                  territory moved. Reports derive it from the tree instead. */}
              <Field
                label="Headquarter"
                htmlFor="doctor-territory"
                required
                hint="Required master Headquarter for this doctor."
              >
                <TerritoryCombobox
                  id="doctor-territory"
                  value={territoryId}
                  onChange={(value) => { setTerritoryId(value); setOrgPlacement(null); }}
                />
              </Field>

              <ClientPlacementFields
                territoryId={territoryId}
                value={orgPlacement}
                onChange={setOrgPlacement}
                deferred={!can("doctors", "full")}
              />

              <Field label="Expected business (₹/month)" htmlFor="doctor-expected">
                <input
                  id="doctor-expected"
                  type="number"
                  inputMode="numeric"
                  value={expectedBusiness}
                  onChange={(e) => setExpectedBusiness(e.target.value)}
                  placeholder="50000"
                  className="pr-input"
                />
              </Field>
            </div>
          </fieldset>

          <fieldset className="space-y-4">
            <legend className="text-sm font-semibold mb-3" style={{ color: "var(--pr-brand-600)" }}>
              Relationship dates
            </legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Birthday (optional)"
                htmlFor="doctor-dob"
                hint="We'll remind the team to send greetings"
                icon={<Cake size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <div>
                  <input
                    id="doctor-dob"
                    type="date"
                    value={dateOfBirth}
                    max={TODAY}
                    min="1900-01-01"
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    className="pr-input"
                    style={{
                      borderColor: dobErr ? "var(--pr-danger)" : undefined,
                    }}
                  />
                  {dobErr && (
                    <p className="mt-1 text-xs" style={{ color: "var(--pr-danger)" }}>{dobErr}</p>
                  )}
                </div>
              </Field>

              <Field
                label="Anniversary (optional)"
                htmlFor="doctor-anniversary"
                hint="Practice or clinic anniversary"
                icon={<Heart size={15} style={{ color: "var(--pr-brand-600)" }} />}
              >
                <div>
                  <input
                    id="doctor-anniversary"
                    type="date"
                    value={anniversary}
                    max={TODAY}
                    min="1900-01-01"
                    onChange={(e) => setAnniversary(e.target.value)}
                    className="pr-input"
                    style={{
                      borderColor: annErr ? "var(--pr-danger)" : undefined,
                    }}
                  />
                  {annErr && (
                    <p className="mt-1 text-xs" style={{ color: "var(--pr-danger)" }}>{annErr}</p>
                  )}
                </div>
              </Field>
            </div>
          </fieldset>

          <FormError message={error} />

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button magnetic shine type="submit" disabled={loading || !!phoneErr || !!dobErr || !!annErr}>
              {loading ? "Saving..." : <ClientSaveLabel module="doctors" />}
            </Button>
            <Link href="/doctors" className="text-sm font-medium" style={{ color: "var(--pr-text-secondary)" }}>
              Cancel
            </Link>
          </div>
        </form>
      </section>

      <aside className="space-y-4">
        <div className="pr-panel p-5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          <div className="text-sm font-semibold" style={{ color: "var(--pr-text-primary)" }}>
            What happens next
          </div>
          <ul className="mt-4 space-y-3">
            <li>Write-access submissions appear in the directory only after approval.</li>
            <li>Managers can plan the first visit from the doctor detail page.</li>
            <li>The new doctor becomes available for route planning and coverage review.</li>
          </ul>
        </div>
      </aside>
    </div>
  );
}
