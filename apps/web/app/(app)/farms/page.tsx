"use client";

import { trackClientSubmission, ClientSaveLabel } from "@/lib/clientApproval";
import dynamic from "next/dynamic";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Tractor, Plus, Search, Pencil, MapPin, Phone, Upload, Trash2, X } from "lucide-react";
import {
  fetchFarms, createFarm, updateFarm, deleteFarm, type Farm, type ClientOrgPlacementInput,
} from "@/lib/api";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Badge } from "@/components/ui/Badge";
import { SearchInput } from "@/components/ui/SearchInput";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";
import { ClientBulkUpload } from "@/components/clients/ClientBulkUpload";
import { ClientPlacementBulkUpload } from "@/components/clients/ClientPlacementBulkUpload";
import { LocationPendingBadge, LocationPendingToggle } from "@/components/clients/LocationPending";
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { ClientLocationMap } from "@/components/clients/ClientLocationMap";
import { ClientPlacementFields } from "@/components/org/ClientPlacementFields";
import { ClientPlacementFilters, type PlacementFilterValue } from "@/components/org/ClientPlacementFilters";
import { clientPlacementPath } from "@/lib/clientPlacement";
// Mirrors the API's `client-validation.ts`. This form had no validation at all
// — it leaned on the browser's `required`/`minLength` attributes, which say
// nothing about a GST number or a phone number.
import {
  drugLicenceError, emailError, foodLicenceError, gstError, normalisePhone,
  phoneError, requiredError, sanitisePhoneInput,
} from "@/lib/fieldValidators";

// Same picker the chemist form uses — search by address, locality, landmark or
// pincode, drag the marker, and reverse-geocode back to address and city.
// Loaded lazily because it pulls in Leaflet, which has no SSR story.
const LocationGeofencePicker = dynamic(
  () => import("@/components/territories/LocationGeofencePicker").then(m => m.LocationGeofencePicker),
  { ssr: false, loading: () => <div className="h-64 rounded-lg animate-pulse" style={{ background: "var(--pr-surface-raised)" }} /> },
);

const PAGE_SIZE = 50;

type FormState = {
  name: string; ownerName: string; contactPerson: string; phone: string; phone2: string;
  email: string; address: string; city: string; territory: string; territoryId: string; gstNo: string;
  drugLicenseNo: string; foodLicenseNo: string; tier: "A" | "B" | "C";
  // Kept as strings so a half-typed coordinate does not become NaN mid-edit;
  // parsed once on save, exactly as the chemist form does.
  latitude: string; longitude: string; geofenceRadiusMeters: string;
};

const EMPTY: FormState = {
  name: "", ownerName: "", contactPerson: "", phone: "", phone2: "", email: "",
  address: "", city: "", territory: "", territoryId: "", gstNo: "", drugLicenseNo: "", foodLicenseNo: "", tier: "B",
  latitude: "", longitude: "", geofenceRadiusMeters: "100",
};

let _t: ReturnType<typeof setTimeout> | undefined;

export default function FarmsPage() {
  const qc = useQueryClient();
  const role = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canManage = can("farms", "write");
  const canDeactivate = can("farms", "full");
  // Bulk import publishes directly, so it is offered to `full` access only.
  const canImport = can("farms", "full");

  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);
  const [locationPending, setLocationPending] = useState(false);
  const [placementFilter, setPlacementFilter] = useState<PlacementFilterValue>({ headquarterId: "", routeId: "", areaId: "" });
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Farm | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [orgPlacement, setOrgPlacement] = useState<ClientOrgPlacementInput>(null);
  const [attempted, setAttempted] = useState(false);
  /** Format errors shown on blur, before a submit has been attempted. */
  const [blurred, setBlurred] = useState<Partial<Record<keyof FormState, string | null>>>({});
  /**
   * Which of address and city the map filled in, rather than a person.
   *
   * The map is the first field now, so on a create it fills both before anyone
   * types. If a later pin move then refused to touch them — the old rule was
   * "fill only when blank" — the record would keep the address of the *first*
   * pin while showing the coordinates of the second.
   */
  const [fromMap, setFromMap] = useState<Set<"address" | "city">>(new Set());
  /**
   * Fields already empty on the farm being edited.
   *
   * These rules are new; the farms in the database are not. So: you cannot
   * remove a value that is there, and you cannot be made to invent one that is
   * not — which is also what `UpdateFarm` being `.partial()` says.
   */
  const [grandfathered, setGrandfathered] = useState<Set<keyof FormState>>(new Set());
  const enforced = (k: keyof FormState) => !grandfathered.has(k);
  const [bulkOpen, setBulkOpen] = useState(false);

  const farmsQ = useQuery({
    queryKey: ["farms", debouncedQ, locationPending, placementFilter, page],
    queryFn: () => fetchFarms({ q: debouncedQ || undefined, location: locationPending ? "missing" : undefined,
      headquarterId: placementFilter.headquarterId || undefined, routeId: placementFilter.routeId || undefined,
      areaId: placementFilter.areaId || undefined, page, limit: PAGE_SIZE }),
  });

  const [deleteTarget, setDeleteTarget] = useState<Farm | null>(null);
  const [detailTarget, setDetailTarget] = useState<Farm | null>(null);

  const saveM = useMutation({
    mutationFn: async () => {
      const payload = {
        ...form,
        name: form.name.trim(),
        ownerName: form.ownerName.trim(),
        contactPerson: form.contactPerson.trim(),
        address: form.address.trim(),
        city: form.city.trim(),
        // Sent as the API stores it, and omitted when blank rather than sent as
        // an empty string — a grandfathered field the person did not fill in has
        // to reach the API as "not supplied", which `.partial()` accepts.
        phone: form.phone.trim() ? normalisePhone(form.phone) : undefined,
        phone2: form.phone2.trim() ? normalisePhone(form.phone2) : undefined,
        email: form.email.trim() || undefined,
        gstNo: form.gstNo.trim().toUpperCase() || undefined,
        drugLicenseNo: form.drugLicenseNo.trim().toUpperCase() || undefined,
        foodLicenseNo: form.foodLicenseNo.trim().replace(/[\s-]/g, "") || undefined,
        latitude: form.latitude ? parseFloat(form.latitude) : undefined,
        longitude: form.longitude ? parseFloat(form.longitude) : undefined,
        geofenceRadiusMeters: Number(form.geofenceRadiusMeters || 100),
        orgPlacement,
      };
      if (editTarget) return updateFarm(editTarget.id, payload);
      return createFarm(payload);
    },
    onSuccess: (result) => {
      if (trackClientSubmission(result)) return;
      qc.invalidateQueries({ queryKey: ["farms"] });
      setFormOpen(false);
      setEditTarget(null);
      setForm(EMPTY);
      resetValidation();
    },
  });

  // Soft delete: `DELETE /farms/:id` sets `isActive: false`, and the list only
  // returns active farms, so the row disappears while every visit and tour-plan
  // stop that references it keeps pointing at a row that still exists. A hard
  // delete would have to break those.
  const deleteM = useMutation({
    mutationFn: (id: string) => deleteFarm(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["farms"] });
      setDeleteTarget(null);
    },
  });


  function set<K extends keyof FormState>(k: K, v: FormState[K]) {
    setForm((f) => ({ ...f, [k]: v }));
    setBlurred((prev) => (prev[k] === undefined ? prev : { ...prev, [k]: null }));
    if (k === "address" || k === "city") {
      setFromMap((prev) => {
        if (!prev.has(k)) return prev;
        const next = new Set(prev);
        next.delete(k);
        return next;
      });
    }
  }

  /** Format checks, run on blur per field and again over everything on submit. */
  const FORMATS: Partial<Record<keyof FormState, (v: string) => string | null>> = {
    phone: phoneError, phone2: phoneError, email: emailError,
    gstNo: gstError, drugLicenseNo: drugLicenceError, foodLicenseNo: foodLicenceError,
  };
  function checkFormat(k: keyof FormState) {
    setBlurred((prev) => ({ ...prev, [k]: FORMATS[k]?.(form[k] as string) ?? null }));
  }

  /** The required half, silent on a grandfathered field. */
  const req = (k: keyof FormState, minLength = 1) =>
    enforced(k) ? requiredError(form[k] as string, { attempted, minLength }) : null;
  /** The format half, which speaks on blur and again on submit. */
  const fmt = (k: keyof FormState) =>
    blurred[k] ?? (attempted ? FORMATS[k]?.(form[k] as string) ?? null : null);

  const errors: Partial<Record<keyof FormState, string | null>> = {
    name: req("name", 1),
    ownerName: null,
    contactPerson: null,
    address: null,
    city: null,
    territoryId: req("territoryId"),
    phone: fmt("phone"),
    gstNo: fmt("gstNo"),
    drugLicenseNo: fmt("drugLicenseNo"),
    foodLicenseNo: fmt("foodLicenseNo"),
    phone2: fmt("phone2"),
    email: fmt("email"),
  };

  // The pin is a pair or it is nothing. Required on create only — a farm
  // recorded before the map was mandatory must stay editable without someone
  // having to guess where it is.
  const hasPin = !!form.latitude && !!form.longitude;
  const locationErr = attempted && !editTarget && !hasPin
    ? "Pin the farm on the map before saving."
    : null;

  /**
   * Gate the submit, which the browser used to do on its own.
   *
   * A native `required` attribute cannot express "a ten-digit phone number" or
   * "a valid GSTIN", so the form submitted and the API answered with a bare 400
   * naming every failing field at once.
   */
  function handleSubmit() {
    setAttempted(true);
    // Recomputed here rather than read off `errors`, which was built from the
    // render before `attempted` flipped and so still says nothing is wrong.
    const required: Array<[keyof FormState, number]> = [
      ["name", 1], ["territoryId", 1],
    ];
    const missing = required.some(([k, min]) => enforced(k) && (form[k] as string).trim().length < min);
    const keys = Object.keys(FORMATS) as Array<keyof FormState>;
    const badFormat = keys.some((k) => FORMATS[k]!(form[k] as string) !== null);
    if (missing || badFormat || (!editTarget && !hasPin)) {
      setBlurred(Object.fromEntries(keys.map((k) => [k, FORMATS[k]!(form[k] as string)])));
      return;
    }
    saveM.mutate();
  }

  function handleSearch(val: string) {
    setQ(val);
    clearTimeout(_t);
    _t = setTimeout(() => { setDebouncedQ(val); setPage(1); }, 350);
  }

  function resetValidation(loaded?: FormState) {
    setAttempted(false);
    setBlurred({});
    setFromMap(new Set());
    setGrandfathered(
      loaded
        ? new Set(
            (Object.keys(loaded) as Array<keyof FormState>)
              .filter((k) => typeof loaded[k] === "string" && !(loaded[k] as string).trim()),
          )
        : new Set(),
    );
  }

  function openCreate() { setEditTarget(null); setForm(EMPTY); setOrgPlacement(null); resetValidation(); setFormOpen(true); }
  function openEdit(f: Farm) {
    setEditTarget(f);
    const loaded: FormState = {
      name: f.name, ownerName: f.ownerName ?? "", contactPerson: f.contactPerson ?? "",
      phone: f.phone ?? "", phone2: f.phone2 ?? "", email: f.email ?? "", address: f.address ?? "",
      city: f.city ?? "", territory: f.territory ?? "", territoryId: f.territoryId ?? "", gstNo: f.gstNo ?? "",
      drugLicenseNo: f.drugLicenseNo ?? "", foodLicenseNo: f.foodLicenseNo ?? "", tier: f.tier,
      latitude: f.latitude != null ? String(f.latitude) : "",
      longitude: f.longitude != null ? String(f.longitude) : "",
      geofenceRadiusMeters: String(f.geofenceRadiusMeters ?? 300),
    };
    setForm(loaded);
    setOrgPlacement(f.orgPlacement?.route ? {
      route: { id: f.orgPlacement.route.id },
      area: f.orgPlacement.area ? { id: f.orgPlacement.area.id } : null,
    } : null);
    resetValidation(loaded);
    setFormOpen(true);
  }


  const items = farmsQ.data?.items ?? [];
  const totalPages = farmsQ.data?.totalPages ?? 1;
  const hasFilters = !!(debouncedQ || locationPending || placementFilter.headquarterId || placementFilter.routeId || placementFilter.areaId);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Clients"
        title="Farms"
        description="Poultry, dairy and veterinary farms in your Headquarters."
        actions={
          canManage ? (
            <div className="flex gap-2">
              {canImport && (
                <>
                  <ClientPlacementBulkUpload type="farm" size="md" />
                  <Button variant="secondary" onClick={() => setBulkOpen(true)}>
                    <Upload size={16} /> Bulk upload
                  </Button>
                </>
              )}
              <Button onClick={openCreate}>
                <Plus size={16} /> New farm
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="mt-5 flex items-center gap-2">
          <SearchInput containerClassName="w-64" placeholder="Search name, code, city, owner…" aria-label="Search farms" value={q} onChange={(e) => handleSearch(e.target.value)} />
          <LocationPendingToggle checked={locationPending} onChange={(next) => { setLocationPending(next); setPage(1); }} />
          <ClientPlacementFilters value={placementFilter} onChange={(next) => { setPlacementFilter(next); setPage(1); }} />
          {hasFilters && (
            <button type="button" className="flex items-center gap-1 text-xs" style={{ color: "var(--pr-text-muted)" }}
              onClick={() => { setQ(""); setDebouncedQ(""); setLocationPending(false); setPlacementFilter({ headquarterId: "", routeId: "", areaId: "" }); setPage(1); }}>
              <X size={12} /> Clear
            </button>
          )}
        </div>
      </PageHeader>

      {farmsQ.isLoading ? (
        <div className="space-y-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
      ) : items.length === 0 ? (
        <EmptyState Icon={Tractor} title="No farms yet" description="Add farms to plan visits and log orders." />
      ) : (
        <div className="pr-card overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left" style={{ color: "var(--pr-text-secondary)" }}>
                <th className="px-4 py-3 font-medium">Code</th>
                <th className="px-4 py-3 font-medium">Name</th>
                <th className="px-4 py-3 font-medium">Owner</th>
                <th className="px-4 py-3 font-medium">City</th>
                <th className="px-4 py-3 font-medium">Headquarter</th>
                <th className="px-4 py-3 font-medium">Phone</th>
                <th className="px-4 py-3 font-medium">Category</th>
                <th className="px-4 py-3 font-medium">Location</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {items.map((f) => (
                <tr
                  key={f.id}
                  className="border-t cursor-pointer transition-colors hover:bg-(--pr-surface-raised)"
                  style={{ borderColor: "var(--pr-border)" }}
                  onClick={() => setDetailTarget(f)}
                >
                  <td className="px-4 py-3 font-mono text-xs">{f.code ?? "—"}</td>
                  <td className="px-4 py-3 font-medium">
                    {f.name}
                  </td>
                  <td className="px-4 py-3">{f.ownerName ?? "—"}</td>
                  <td className="px-4 py-3"><span className="inline-flex items-center gap-1"><MapPin size={12} />{f.city ?? "—"}</span></td>
                  <td className="px-4 py-3 text-xs">{clientPlacementPath(f.headquarter, f.orgPlacement, f.territory)}</td>
                  <td className="px-4 py-3">{f.phone ? <span className="inline-flex items-center gap-1"><Phone size={12} />{f.phone}</span> : "—"}</td>
                  <td className="px-4 py-3"><Badge tone={f.tier === "A" ? "brand" : f.tier === "B" ? "info" : "neutral"}>{f.tier}</Badge></td>
                  {/* A farm with no pin cannot appear in the location-based tour
                      planner, so it is worth seeing at a glance which are
                      missing one rather than discovering it while planning. */}
                  <td className="px-4 py-3">
                    {f.latitude != null && f.longitude != null ? (
                      <button
                        type="button"
                        onClick={(event) => { event.stopPropagation(); setDetailTarget(f); }}
                        className="inline-flex items-center gap-1 text-xs underline"
                        style={{ color: "var(--pr-brand-600)" }}
                      >
                        <MapPin size={12} /> View
                      </button>
                    ) : (
                      <LocationPendingBadge />
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canManage && (
                      <div className="flex items-center justify-end gap-3">
                        <button onClick={(event) => { event.stopPropagation(); openEdit(f); }} className="opacity-70 hover:opacity-100" aria-label={`Edit ${f.name}`}>
                          <Pencil size={15} />
                        </button>
                        {canDeactivate && (
                          <button
                            onClick={(event) => { event.stopPropagation(); setDeleteTarget(f); }}
                            className="opacity-70 hover:opacity-100"
                            aria-label={`Deactivate ${f.name}`}
                            style={{ color: "var(--pr-danger-500)" }}
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <RightDrawer
        open={!!detailTarget}
        onClose={() => setDetailTarget(null)}
        title={detailTarget?.name ?? ""}
        description={detailTarget ? `${detailTarget.city} · ${clientPlacementPath(detailTarget.headquarter, detailTarget.orgPlacement, detailTarget.territory)}` : undefined}
        icon={<Tractor size={17} />}
        width={620}
        footer={detailTarget && canManage ? (
          <div className="flex w-full items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => { const target = detailTarget; setDetailTarget(null); openEdit(target); }}>
              <Pencil size={13} /> Edit farm
            </Button>
            {canDeactivate && (
              <Button variant="ghost" size="sm" style={{ color: "var(--pr-danger-500)" }} onClick={() => { setDeleteTarget(detailTarget); setDetailTarget(null); }}>
                <Trash2 size={13} /> Deactivate
              </Button>
            )}
          </div>
        ) : undefined}
      >
        {detailTarget && (
          <div className="space-y-5">
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              {([
                ["Code", detailTarget.code],
                ["Owner", detailTarget.ownerName],
                ["Contact person", detailTarget.contactPerson],
                ["Phone", detailTarget.phone],
                ["Alternate phone", detailTarget.phone2],
                ["Email", detailTarget.email],
                ["Address", detailTarget.address],
                ["City", detailTarget.city],
                ["Placement", clientPlacementPath(detailTarget.headquarter, detailTarget.orgPlacement, detailTarget.territory)],
                ["Category", detailTarget.tier],
                ["GST number", detailTarget.gstNo],
                ["Drug licence", detailTarget.drugLicenseNo],
                ["Food licence", detailTarget.foodLicenseNo],
              ] as Array<[string, unknown]>).filter(([, value]) => value != null && String(value).trim()).map(([label, value]) => (
                <div key={label}>
                  <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{label}</div>
                  <div className="mt-1 text-sm break-words">{String(value)}</div>
                </div>
              ))}
            </div>
            <ClientLocationMap
              latitude={detailTarget.latitude}
              longitude={detailTarget.longitude}
              onEdit={canManage ? () => { const target = detailTarget; setDetailTarget(null); openEdit(target); } : undefined}
            />
          </div>
        )}
      </RightDrawer>

      {deleteTarget && (
        <Modal
          open
          onClose={() => { setDeleteTarget(null); deleteM.reset(); }}
          title={`Deactivate ${deleteTarget.name}?`}
          maxWidth={480}
        >
          <div className="space-y-4">
            <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
              {deleteTarget.name}{deleteTarget.city ? ` · ${deleteTarget.city}` : ""} will be
              removed from the directory and from every picker.
            </p>
            <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
              {/* Said plainly, because "delete" usually is not reversible and
                  here it is — an admin needs to know which one this is. */}
              Visits and tour-plan stops already recorded against this farm are kept.
              An admin can restore it later.
            </p>
            {deleteM.error && (
              <div className="text-xs" style={{ color: "var(--pr-danger)" }}>
                {(deleteM.error as Error).message}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeleteTarget(null)} disabled={deleteM.isPending}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => deleteM.mutate(deleteTarget.id)}
                disabled={deleteM.isPending}
              >
                <Trash2 size={14} />
                {deleteM.isPending ? "Deactivating…" : "Deactivate farm"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span>Page {page} of {totalPages}</span>
          <Button variant="ghost" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}

      <Modal open={formOpen} onClose={() => setFormOpen(false)} title={editTarget ? "Edit farm" : "New farm"} maxWidth={640}>
        <form
          onSubmit={(e) => { e.preventDefault(); handleSubmit(); }}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          {/* Location, first. Ahead of the address rather than under it:
              pinning fills the street address and the city, so asking for it
              first turns two fields the person would have typed into two they
              only check — and it puts the required field they used to scroll
              past where they cannot miss it. */}
          <Field
            label="Pin location on map"
            icon={<MapPin size={13} />}
            className="sm:col-span-2"
            required={!editTarget}
            error={locationErr}
          >
            <div className="rounded-(--pr-radius-md)"
              style={locationErr ? { boxShadow: "0 0 0 1px var(--pr-danger-500)" } : undefined}>
              <LocationGeofencePicker
                clientKind="farm"
                minRadius={25}
                initialLat={form.latitude ? parseFloat(form.latitude) : null}
                initialLng={form.longitude ? parseFloat(form.longitude) : null}
                initialAddress={form.address || undefined}
                initialRadius={Number(form.geofenceRadiusMeters || 100)}
                maxRadius={5000}
                onChange={({ latitude, longitude, geofenceRadiusMeters }) => {
                  set("latitude", latitude.toFixed(6));
                  set("longitude", longitude.toFixed(6));
                  set("geofenceRadiusMeters", String(geofenceRadiusMeters));
                }}
                onResolvedMeta={({ address, city }) => {
                  // Replace what the map wrote; never what a person typed. See
                  // `fromMap` — without this, moving the pin leaves the first
                  // pin's address under the second pin's coordinates.
                  setForm(prev => ({
                    ...prev,
                    address: prev.address.trim() && !fromMap.has("address") ? prev.address : (address ?? prev.address),
                    city: prev.city.trim() && !fromMap.has("city") ? prev.city : (city ?? prev.city),
                  }));
                  setFromMap(prev => {
                    const next = new Set(prev);
                    if (address) next.add("address");
                    if (city) next.add("city");
                    return next;
                  });
                }}
              />
            </div>
            <p className="mt-1.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              {hasPin
                ? `📍 ${parseFloat(form.latitude).toFixed(6)}, ${parseFloat(form.longitude).toFixed(6)} — address and city below are filled in from here, and stay editable.`
                : "Search, click the map, or drag the marker. The address and city below fill in from the pin."}
            </p>
          </Field>

          <Field label="Address" htmlFor="f-addr" error={errors.address} className="sm:col-span-2">
            <input id="f-addr" className={`pr-input${errors.address ? " pr-input--error" : ""}`}
              value={form.address} onChange={(e) => set("address", e.target.value)} />
          </Field>
          <Field label="City" htmlFor="f-city" error={errors.city}>
            <input id="f-city" className={`pr-input${errors.city ? " pr-input--error" : ""}`}
              value={form.city} onChange={(e) => set("city", e.target.value)} />
          </Field>
          <Field label="Headquarter" htmlFor="f-terr" required={enforced("territoryId")} error={errors.territoryId} hint="From the Headquarter master.">
            <TerritoryCombobox
              id="f-terr"
              value={form.territoryId}
              legacyName={form.territory}
              onChange={(v) => { set("territoryId", v); setOrgPlacement(null); }}
            />
          </Field>
          <ClientPlacementFields
            territoryId={form.territoryId}
            value={orgPlacement}
            existing={editTarget?.orgPlacement}
            onChange={setOrgPlacement}
            deferred={!can("farms", "full")}
          />

          <Field label="Farm name" htmlFor="f-name" required={enforced("name")} error={errors.name} className="sm:col-span-2">
            <input id="f-name" className={`pr-input${errors.name ? " pr-input--error" : ""}`}
              value={form.name} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label="Owner name" htmlFor="f-owner" error={errors.ownerName}>
            <input id="f-owner" className={`pr-input${errors.ownerName ? " pr-input--error" : ""}`}
              value={form.ownerName} onChange={(e) => set("ownerName", e.target.value)} />
          </Field>
          <Field label="Contact person" htmlFor="f-contact" error={errors.contactPerson}>
            <input id="f-contact" className={`pr-input${errors.contactPerson ? " pr-input--error" : ""}`}
              value={form.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} />
          </Field>
          {/* 10 digits, as the column stores them. */}
          <Field label="Phone" htmlFor="f-phone" error={errors.phone}>
            <input id="f-phone" className={`pr-input${errors.phone ? " pr-input--error" : ""}`}
              type="tel" inputMode="numeric" maxLength={10} placeholder="9876543210"
              value={form.phone} onChange={(e) => set("phone", sanitisePhoneInput(e.target.value))}
              onPaste={(e) => { e.preventDefault(); set("phone", sanitisePhoneInput(e.clipboardData.getData("text"))); }}
              onBlur={() => checkFormat("phone")} />
          </Field>
          <Field label="Alternate phone" htmlFor="f-phone2" error={errors.phone2}>
            <input id="f-phone2" className={`pr-input${errors.phone2 ? " pr-input--error" : ""}`}
              type="tel" inputMode="numeric" maxLength={10} placeholder="Optional"
              value={form.phone2} onChange={(e) => set("phone2", sanitisePhoneInput(e.target.value))}
              onPaste={(e) => { e.preventDefault(); set("phone2", sanitisePhoneInput(e.clipboardData.getData("text"))); }}
              onBlur={() => checkFormat("phone2")} />
          </Field>
          <Field label="Email" htmlFor="f-email" error={errors.email} className="sm:col-span-2">
            <input id="f-email" className={`pr-input${errors.email ? " pr-input--error" : ""}`}
              type="email" placeholder="farm@example.com"
              value={form.email} onChange={(e) => set("email", e.target.value)}
              onBlur={() => checkFormat("email")} />
          </Field>

          {/* Licences — required and format-checked now. The farm form had no
              validation on these at all, so a GST number the chemist form would
              have rejected was accepted here and stored. */}
          <Field label="GST No" htmlFor="f-gst" error={errors.gstNo}>
            <input id="f-gst" className={`pr-input font-mono${errors.gstNo ? " pr-input--error" : ""}`}
              placeholder="27AXXXX1234A1ZX" value={form.gstNo}
              onChange={(e) => set("gstNo", e.target.value.toUpperCase())}
              onBlur={() => checkFormat("gstNo")} />
          </Field>
          <Field label="Category" htmlFor="f-tier">
            <select id="f-tier" className="pr-input" value={form.tier} onChange={(e) => set("tier", e.target.value as "A" | "B" | "C")}>
              <option value="A">Category A</option>
              <option value="B">Category B</option>
              <option value="C">Category C</option>
            </select>
          </Field>
          <Field label="Drug licence No" htmlFor="f-dl" error={errors.drugLicenseNo}>
            <input id="f-dl" className={`pr-input font-mono${errors.drugLicenseNo ? " pr-input--error" : ""}`}
              placeholder="MH/R/2024/001234" value={form.drugLicenseNo}
              onChange={(e) => set("drugLicenseNo", e.target.value.toUpperCase())}
              onBlur={() => checkFormat("drugLicenseNo")} />
          </Field>
          <Field label="Food licence No" htmlFor="f-fl" error={errors.foodLicenseNo}>
            <input id="f-fl" className={`pr-input font-mono${errors.foodLicenseNo ? " pr-input--error" : ""}`}
              inputMode="numeric" placeholder="10012345678901" value={form.foodLicenseNo}
              onChange={(e) => set("foodLicenseNo", e.target.value)}
              onBlur={() => checkFormat("foodLicenseNo")} />
          </Field>

          <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setFormOpen(false)}>Cancel</Button>
            <Button type="submit" loading={saveM.isPending}><ClientSaveLabel module="farms" /></Button>
          </div>
        </form>
      </Modal>

      <ClientBulkUpload type="farm" open={bulkOpen} onClose={() => setBulkOpen(false)} />
    </div>
  );
}
