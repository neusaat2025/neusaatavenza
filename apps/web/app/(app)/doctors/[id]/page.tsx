"use client";

import { trackClientSubmission, ClientSaveLabel } from "@/lib/clientApproval";
import { use, useMemo, useState } from "react";
import { quantityText } from '@/lib/product-units';
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRightLeft,
  Building2,
  Cake,
  Heart,
  MapPin,
  Package,
  Pencil,
  Phone,
  Sparkles,
  Stethoscope,
  Trash2,
  UserX,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Modal } from "@/components/ui/Modal";
import { Field, FormError } from "@/components/ui/Field";
import { SpecialtyCombobox } from "@/components/doctors/SpecialtyCombobox";
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { ClientPlacementFields } from "@/components/org/ClientPlacementFields";
import { api } from "@/lib/apiClient";
import { phoneError, sanitisePhoneInput } from "@/lib/fieldValidators";
import { QuickCustomerOrder } from "@/components/orders/QuickCustomerOrder";
import { usePermStore } from "@/stores/permStore";
import {
  fetchDoctorInventory,
  fetchInventory,
  issueDoctorInventory,
  returnDoctorInventory,
  updateDoctor,
  deleteDoctor,
  type ClientOrgPlacement,
  type ClientOrgPlacementInput,
} from "@/lib/api";

/* ---------- types ---------- */
interface DoctorDetail {
  id: string;
  name: string;
  salutation: string | null;
  firstName: string | null;
  lastName: string | null;
  specialty: string;
  qualification: string | null;
  gender: string | null;
  division: "human" | "veterinary";
  hospital: string | null;
  city: string;
  state: string | null;
  tier: "A" | "B" | "C";
  phone: string | null;
  email: string | null;
  notes: string | null;
  lastVisitAt: string | null;
  address: string | null;
  street1: string | null;
  street2: string | null;
  landmark: string | null;
  taluk: string | null;
  district: string | null;
  pincode: string | null;
  territory: string | null;
  territoryId: string | null;
  headquarter?: { id: string; name: string } | null;
  orgPlacement?: ClientOrgPlacement;
  doctorType: string;
  category: string | null;
  expectedBusiness: string | null;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number | null;
  dateOfBirth: string | null;
  anniversary: string | null;
  visits: Array<{
    id: string;
    scheduledAt: string;
    status: "planned" | "in_progress" | "completed" | "missed";
    notes: string | null;
    rep: { id: string; name: string } | null;
  }>;
}

const ClientLocationMap = dynamic(
  () => import("@/components/clients/ClientLocationMap").then((m) => m.ClientLocationMap),
  { ssr: false, loading: () => <Skeleton className="h-56 w-full" /> },
);
const LocationGeofencePicker = dynamic(
  () => import("@/components/territories/LocationGeofencePicker").then((m) => m.LocationGeofencePicker),
  { ssr: false, loading: () => <Skeleton className="h-72 w-full" /> },
);

const TODAY = new Date().toISOString().split("T")[0]!;

/* ---------- phone helpers ---------- */

function toDateInput(v: string | null | undefined): string {
  if (!v) return "";
  try { return new Date(v).toISOString().split("T")[0]!; } catch { return ""; }
}

/* ---------- page ---------- */
export default function DoctorDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const qc = useQueryClient();
  const canAi = usePermStore((state) => state.canAi);
  const can = usePermStore((state) => state.can);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ["doctor", id],
    queryFn: () => api<DoctorDetail>(`/doctors/${id}`),
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteDoctor(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["doctors"] });
      router.push("/doctors");
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <Skeleton className="h-96 lg:col-span-3" />
          <Skeleton className="h-96 lg:col-span-2" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return <EmptyState Icon={UserX} title="Doctor not found" description="This doctor may have been removed or you don't have access." />;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        <Link href="/doctors" className="inline-flex items-center gap-1 hover:underline">
          <ArrowLeft size={14} /> All doctors
        </Link>
      </div>

      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Doctor profile
            <span className="pr-eyebrow-dot" aria-hidden />
            Relationship view
          </div>
          <h1 className="pr-page-title">{data.name}</h1>
          <div className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            {data.specialty}{data.hospital ? ` · ${data.hospital}` : ""}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <QuickCustomerOrder id={data.id} name={data.name} />
          <Badge tone="info">
            {data.division === "veterinary" ? "Veterinary" : "Human"}
          </Badge>
          <Badge tone={data.tier === "A" ? "success" : data.tier === "B" ? "warning" : "neutral"}>
            {data.tier}-class
          </Badge>
          <Button variant="secondary" onClick={() => setEditOpen(true)}>
            <Pencil size={14} /> Edit
          </Button>
          <Button variant="secondary" onClick={() => setDeleteOpen(true)}>
            <Trash2 size={14} style={{ color: "var(--pr-danger)" }} />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <section className="lg:col-span-3 space-y-6">
          <div className="pr-panel p-6">
            <SectionEyebrow label="Profile" />
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <Info icon={<Stethoscope size={14} />} label="Name" value={[data.salutation, data.firstName, data.lastName].filter(Boolean).join(" ") || data.name} />
              {data.gender && <Info icon={<Stethoscope size={14} />} label="Gender" value={data.gender} />}
              {data.qualification && <Info icon={<Stethoscope size={14} />} label="Qualification" value={data.qualification} />}
              <Info icon={<Stethoscope size={14} />} label="Practice type" value={data.division === "veterinary" ? "Veterinary medicine" : "Human medicine"} />
              <Info icon={<Stethoscope size={14} />} label="Doctor type" value={data.doctorType.replaceAll("_", " ")} />
              <Info icon={<Stethoscope size={14} />} label="Specialty" value={data.specialty} />
              <Info icon={<Building2 size={14} />} label="Hospital" value={data.hospital ?? "—"} />
              <Info icon={<MapPin size={14} />} label="Address" value={[data.address, data.street1, data.street2, data.landmark, data.taluk, data.city, data.district, data.state, data.pincode].filter(Boolean).join(", ") || "—"} />
              {(data.headquarter || data.territory) && (
                <Info
                  icon={<MapPin size={14} />}
                  label="Placement"
                  value={[
                    data.headquarter?.name ?? data.territory,
                    data.orgPlacement?.route?.name ?? "Unassigned",
                    data.orgPlacement?.area?.name ?? "Unassigned",
                  ].join(" · ")}
                />
              )}
              <Info icon={<Stethoscope size={14} />} label="Category" value={data.category ?? data.tier} />
              {data.expectedBusiness && <Info icon={<Stethoscope size={14} />} label="Expected monthly business" value={data.expectedBusiness} />}
              {data.phone && <Info icon={<Phone size={14} />} label="Phone" value={data.phone} />}
              {data.email && <Info icon={<Phone size={14} />} label="Email" value={data.email} />}
              {data.dateOfBirth && (
                <Info icon={<Cake size={14} />} label="Birthday" value={new Date(data.dateOfBirth).toLocaleDateString("en-IN", { day: "numeric", month: "long" })} />
              )}
              {data.anniversary && (
                <Info icon={<Heart size={14} />} label="Anniversary" value={new Date(data.anniversary).toLocaleDateString("en-IN", { day: "numeric", month: "long" })} />
              )}
            </div>
            <div className="mt-5">
              <SectionEyebrow label="Map location" />
              <div className="mt-2"><ClientLocationMap latitude={data.latitude} longitude={data.longitude} onEdit={() => setEditOpen(true)} /></div>
            </div>
            {data.notes && (
              <div className="mt-4 rounded-2xl p-4 text-sm whitespace-pre-wrap" style={{ background: "var(--pr-surface)", color: "var(--pr-text-secondary)" }}>
                {data.notes}
              </div>
            )}
          </div>

          <div className="pr-panel p-6">
            <SectionEyebrow label={`Recent visits (${data.visits.length})`} />
            {data.visits.length === 0 ? (
              <div className="mt-3 text-sm" style={{ color: "var(--pr-text-secondary)" }}>No visits yet.</div>
            ) : (
              <ul className="mt-3 divide-y" style={{ borderColor: "var(--pr-border)" }}>
                {data.visits.map((v) => (
                  <li key={v.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                    <Link href={`/visits/${v.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:opacity-90">
                      <div>
                        <div className="font-medium">{new Date(v.scheduledAt).toLocaleString()}</div>
                        <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                          {v.rep?.name ?? "Unassigned"}
                          {v.notes ? ` · ${v.notes.slice(0, 60)}${v.notes.length > 60 ? "…" : ""}` : ""}
                        </div>
                      </div>
                      <Badge
                        tone={
                          v.status === "completed" ? "success"
                            : v.status === "missed" ? "danger"
                              : v.status === "in_progress" ? "info" : "neutral"
                        }
                      >
                        {v.status}
                      </Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {can("samples") && <DoctorInventoryCard doctorId={data.id} />}
        </section>

        {canAi() && <aside className="lg:col-span-2">
          <VisitPrepCard doctor={data} />
        </aside>}
      </div>

      {/* Edit modal */}
      <EditDoctorModal
        open={editOpen}
        doctor={data}
        onClose={() => setEditOpen(false)}
        onSuccess={() => {
          setEditOpen(false);
          qc.invalidateQueries({ queryKey: ["doctor", id] });
          qc.invalidateQueries({ queryKey: ["doctors"] });
        }}
      />

      {/* Delete confirmation */}
      <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete doctor" maxWidth={420}>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          Are you sure you want to delete <strong style={{ color: "var(--pr-text-primary)" }}>{data.name}</strong>?
          This will permanently remove their record and cannot be undone.
        </p>
        {data.visits.length > 0 && (
          <div className="mt-3 rounded-lg px-3 py-2.5 text-sm" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
            This doctor has {data.visits.length} visit record{data.visits.length !== 1 ? "s" : ""} linked. The delete may be blocked by the server.
          </div>
        )}
        <div className="flex justify-end gap-2 mt-6 pt-4" style={{ borderTop: "1px solid var(--pr-border)" }}>
          <Button variant="ghost" onClick={() => setDeleteOpen(false)}>Cancel</Button>
          <Button
            variant="destructive"
            disabled={deleteMut.isPending}
            onClick={() => deleteMut.mutate()}
          >
            <Trash2 size={14} />{deleteMut.isPending ? "Deleting…" : "Delete doctor"}
          </Button>
        </div>
        {deleteMut.isError && (
          <p className="mt-2 text-sm" style={{ color: "var(--pr-danger)" }}>
            {(deleteMut.error as Error).message || "Failed to delete doctor"}
          </p>
        )}
      </Modal>
    </div>
  );
}

/* ---------- Edit modal ---------- */
function EditDoctorModal({
  open,
  doctor,
  onClose,
  onSuccess,
}: {
  open: boolean;
  doctor: DoctorDetail;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [name, setName] = useState(doctor.name);
  const [specialty, setSpecialty] = useState(doctor.specialty);
  const [division, setDivision] = useState<"human" | "veterinary">(doctor.division ?? "human");
  const [city, setCity] = useState(doctor.city);
  const [hospital, setHospital] = useState(doctor.hospital ?? "");
  const [address, setAddress] = useState(doctor.address ?? "");
  const [phoneDigits, setPhoneDigits] = useState(sanitisePhoneInput(doctor.phone ?? ""));
  const [tier, setTier] = useState<"A" | "B" | "C">(doctor.tier);
  const [territoryId, setTerritoryId] = useState(doctor.territoryId ?? "");
  const [orgPlacement, setOrgPlacement] = useState<ClientOrgPlacementInput>(() =>
    doctor.orgPlacement?.route ? {
      route: { id: doctor.orgPlacement.route.id },
      area: doctor.orgPlacement.area ? { id: doctor.orgPlacement.area.id } : null,
    } : null,
  );
  const [dateOfBirth, setDateOfBirth] = useState(toDateInput(doctor.dateOfBirth));
  const [anniversary, setAnniversary] = useState(toDateInput(doctor.anniversary));
  const [location, setLocation] = useState({
    latitude: doctor.latitude,
    longitude: doctor.longitude,
    geofenceRadiusMeters: doctor.geofenceRadiusMeters ?? 300,
    address: doctor.address ?? "",
  });
  const [error, setError] = useState<string | null>(null);

  const phoneErr = phoneDigits ? phoneError(phoneDigits) : null;
  const dobErr = dateOfBirth && dateOfBirth > TODAY ? "Birthday cannot be in the future" : null;
  const annErr = anniversary && anniversary > TODAY ? "Anniversary cannot be in the future" : null;

  const mut = useMutation({
    mutationFn: () => updateDoctor(doctor.id, {
      name: name.trim(),
      specialty: specialty.trim(),
      division,
      city: city.trim(),
      hospital: hospital.trim() || undefined,
      address: address.trim() || undefined,
      phone: phoneDigits || undefined,
      tier,
      territoryId,
      orgPlacement,
      dateOfBirth: dateOfBirth || null,
      anniversary: anniversary || null,
      latitude: location.latitude ?? undefined,
      longitude: location.longitude ?? undefined,
      geofenceRadiusMeters: location.geofenceRadiusMeters,
    }),
    onSuccess: (result) => { if (!trackClientSubmission(result)) onSuccess(); },
    onError: (e) => setError((e as Error).message || "Failed to save"),
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim() || !specialty.trim() || !city.trim()) {
      setError("Name, specialty, and city are required.");
      return;
    }
    if (phoneErr || dobErr || annErr) {
      setError(phoneErr ?? dobErr ?? annErr);
      return;
    }
    mut.mutate();
  }

  return (
    <Modal open={open} onClose={onClose} title={`Edit — ${doctor.name}`} maxWidth={560}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Practice type" htmlFor="edit-division" required>
            <select
              id="edit-division"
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

          <Field label="Doctor name" htmlFor="edit-name" required icon={<UserX size={14} style={{ color: "var(--pr-brand)" }} />}>
            <input id="edit-name" value={name} onChange={(e) => setName(e.target.value)} className="pr-input" required />
          </Field>

          <Field label="Specialty" htmlFor="edit-specialty" required icon={<Stethoscope size={14} style={{ color: "var(--pr-brand)" }} />}>
            <SpecialtyCombobox id="edit-specialty" value={specialty} onChange={setSpecialty} division={division} required />
          </Field>

          <Field label="City" htmlFor="edit-city" required icon={<MapPin size={14} style={{ color: "var(--pr-brand)" }} />}>
            <input id="edit-city" value={city} onChange={(e) => setCity(e.target.value)} className="pr-input" required />
          </Field>

          <Field label="Hospital / clinic" htmlFor="edit-hospital" icon={<Building2 size={14} style={{ color: "var(--pr-brand)" }} />}>
            <input id="edit-hospital" value={hospital} onChange={(e) => setHospital(e.target.value)} className="pr-input" />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Headquarter" htmlFor="edit-doctor-headquarter" required>
            <TerritoryCombobox
              id="edit-doctor-headquarter"
              value={territoryId}
              legacyName={doctor.territory}
              onChange={(value) => { setTerritoryId(value); setOrgPlacement(null); }}
            />
          </Field>
          <ClientPlacementFields
            territoryId={territoryId}
            value={orgPlacement}
            existing={doctor.orgPlacement}
            onChange={setOrgPlacement}
            deferred={!usePermStore.getState().can("doctors", "full")}
          />
          <Field label="Phone" htmlFor="edit-phone" hint="10-digit Indian mobile" icon={<Phone size={14} style={{ color: "var(--pr-brand)" }} />}>
            <div>
              <input
                id="edit-phone"
                type="tel"
                inputMode="numeric"
                value={phoneDigits}
                onChange={(e) => setPhoneDigits(sanitisePhoneInput(e.target.value))}
                onPaste={(e) => { e.preventDefault(); setPhoneDigits(sanitisePhoneInput(e.clipboardData.getData("text"))); }}
                placeholder="9876543210"
                maxLength={10}
                className="pr-input"
                style={{ borderColor: phoneErr ? "var(--pr-danger)" : undefined }}
              />
              {phoneErr && <p className="mt-1 text-[11px]" style={{ color: "var(--pr-danger)" }}>{phoneErr}</p>}
            </div>
          </Field>

          <Field label="Category" htmlFor="edit-tier">
            <select id="edit-tier" value={tier} onChange={(e) => setTier(e.target.value as "A" | "B" | "C")} className="pr-input">
              <option value="A">A — Key account</option>
              <option value="B">B — Growth</option>
              <option value="C">C — Coverage</option>
            </select>
          </Field>
        </div>

        <Field label="Address" htmlFor="edit-address" icon={<Building2 size={14} style={{ color: "var(--pr-brand)" }} />}>
          <textarea id="edit-address" value={address} onChange={(e) => setAddress(e.target.value)} rows={2} className="pr-textarea" />
        </Field>

        <Field label="Visit location and allowed radius" hint="The approved radius is used for visit proximity checks (50–5,000 metres).">
          <LocationGeofencePicker
            clientKind="doctor"
            minRadius={25}
            initialLat={location.latitude ?? undefined}
            initialLng={location.longitude ?? undefined}
            initialRadius={location.geofenceRadiusMeters}
            maxRadius={5000}
            onChange={(value) => {
              setLocation(value);
              if (!address.trim() && value.address) setAddress(value.address);
            }}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Birthday" htmlFor="edit-dob" hint="Reminds team to greet" icon={<Cake size={14} style={{ color: "var(--pr-brand)" }} />}>
            <div>
              <input
                id="edit-dob"
                type="date"
                value={dateOfBirth}
                max={TODAY}
                min="1900-01-01"
                onChange={(e) => setDateOfBirth(e.target.value)}
                className="pr-input"
                style={{ borderColor: dobErr ? "var(--pr-danger)" : undefined }}
              />
              {dobErr && <p className="mt-1 text-[11px]" style={{ color: "var(--pr-danger)" }}>{dobErr}</p>}
            </div>
          </Field>

          <Field label="Anniversary" htmlFor="edit-anniversary" hint="Clinic / practice" icon={<Heart size={14} style={{ color: "var(--pr-brand)" }} />}>
            <div>
              <input
                id="edit-anniversary"
                type="date"
                value={anniversary}
                max={TODAY}
                min="1900-01-01"
                onChange={(e) => setAnniversary(e.target.value)}
                className="pr-input"
                style={{ borderColor: annErr ? "var(--pr-danger)" : undefined }}
              />
              {annErr && <p className="mt-1 text-[11px]" style={{ color: "var(--pr-danger)" }}>{annErr}</p>}
            </div>
          </Field>
        </div>

        <FormError message={error} />

        <div className="flex justify-end gap-2 pt-2" style={{ borderTop: "1px solid var(--pr-border)" }}>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" shine disabled={mut.isPending || !!phoneErr || !!dobErr || !!annErr}>
            {mut.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- sub-components ---------- */
function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div>
      <div className="flex items-center gap-1 text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>
        {icon}{label}
      </div>
      <div className="mt-1">{value}</div>
    </div>
  );
}

function DoctorInventoryCard({ doctorId }: { doctorId: string }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<"issue" | "return">("issue");
  const [productId, setProductId] = useState("");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [actionError, setActionError] = useState("");

  const inventoryQ = useQuery({
    queryKey: ["doctor-inventory", doctorId],
    queryFn: () => fetchDoctorInventory(doctorId),
  });

  const productsQ = useQuery({
    queryKey: ["inventory"],
    queryFn: () => fetchInventory({ limit: 200 }),
  });

  // derive per-selected-product context
  const warehouseItem = productsQ.data?.items.find((p) => p.id === productId);
  const doctorBalance = inventoryQ.data?.balances.find((b) => b.productId === productId);
  const warehouseStock = warehouseItem?.stock ?? 0;
  const doctorQty = doctorBalance?.quantity ?? 0;

  const maxQty = mode === "return" ? doctorQty : undefined;
  const issueWarn = mode === "issue" && productId && qty > warehouseStock;
  const returnWarn = mode === "return" && productId && qty > doctorQty;

  function reset() {
    setProductId("");
    setQty(1);
    setNote("");
    setActionError("");
  }

  function afterSuccess(msg: string) {
    reset();
    setSuccessMsg(msg);
    qc.invalidateQueries({ queryKey: ["doctor-inventory", doctorId] });
    qc.invalidateQueries({ queryKey: ["inventory"] });
    setTimeout(() => setSuccessMsg(""), 3500);
  }

  const issueMut = useMutation({
    mutationFn: () => issueDoctorInventory({ doctorId, productId, quantity: qty, unitVersion: warehouseItem?.unitVersion, note: note || undefined }),
    onSuccess: () => afterSuccess(`Issued ${quantityText(qty,warehouseItem)} × ${warehouseItem?.name ?? "product"} to doctor.`),
    onError: (e) => setActionError((e as Error).message || "Failed to issue"),
  });

  const returnMut = useMutation({
    mutationFn: () => returnDoctorInventory({ doctorId, productId, quantity: qty, unitVersion: warehouseItem?.unitVersion, note: note || undefined }),
    onSuccess: () => afterSuccess(`Returned ${quantityText(qty,warehouseItem)} × ${warehouseItem?.name ?? "product"} to warehouse.`),
    onError: (e) => setActionError((e as Error).message || "Failed to return"),
  });

  const canSubmit = Boolean(productId && qty > 0 && !issueWarn && !returnWarn);
  const isPending = issueMut.isPending || returnMut.isPending;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setActionError("");
    if (!productId) { setActionError("Select a product first."); return; }
    if (qty < 1) { setActionError("Quantity must be at least 1."); return; }
    if (mode === "issue") issueMut.mutate();
    else returnMut.mutate();
  }

  const txnTone = (type: string) =>
    type === "issue" ? "var(--pr-brand-500)" : type === "return" ? "var(--pr-success)" : "var(--pr-text-muted)";

  return (
    <div className="pr-panel space-y-5 p-6">
      <div className="flex items-center justify-between">
        <SectionEyebrow label="Sample Inventory" />
        {/* mode toggle */}
        <div className="pr-segmented">
          {(["issue", "return"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => { setMode(m); reset(); }}
              aria-pressed={mode === m}
              className={`pr-segment capitalize ${mode === m ? "pr-segment-active" : ""}`}
            >
              {m === "issue" ? "⬇ Issue" : "⬆ Return"}
            </button>
          ))}
        </div>
      </div>

      {/* context line */}
      <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
        {mode === "issue"
          ? "Move samples from warehouse stock to this doctor's holding."
          : "Move unused/expired samples back from doctor to warehouse."}
      </p>

      {inventoryQ.isLoading ? (
        <Skeleton className="h-24" />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          {/* product selector */}
          <div>
            <label className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>
              Product
            </label>
            <select
              value={productId}
              onChange={(e) => { setProductId(e.target.value); setQty(1); setActionError(""); }}
              className="pr-select mt-1 w-full"
            >
              <option value="">— Select product —</option>
              {(productsQ.data?.items ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>

            {/* inline stock context for selected product */}
            {productId && (
              <div className="mt-1.5 flex items-center gap-3 text-[11px]">
                <span style={{ color: "var(--pr-text-muted)" }}>
                  Warehouse: <strong style={{ color: warehouseStock <= 10 ? "var(--pr-danger)" : "var(--pr-text-primary)" }}>{warehouseStock}</strong>
                </span>
                <span style={{ color: "var(--pr-border)" }}>·</span>
                <span style={{ color: "var(--pr-text-muted)" }}>
                  At doctor: <strong style={{ color: "var(--pr-text-primary)" }}>{doctorQty}</strong>
                </span>
                {mode === "return" && doctorQty === 0 && (
                  <span style={{ color: "var(--pr-danger)" }}>— nothing to return</span>
                )}
              </div>
            )}
          </div>

          {/* qty */}
          <div>
            <label className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>
              Quantity
            </label>
            <input
              type="number"
              min={1}
              max={maxQty}
              value={qty}
              onChange={(e) => { setQty(Math.max(1, Number(e.target.value) || 1)); setActionError(""); }}
              className="pr-input mt-1 w-full"
              style={{ borderColor: (issueWarn || returnWarn) ? "var(--pr-danger)" : undefined }}
            />
            {issueWarn && (
              <p className="mt-1 text-[11px]" style={{ color: "var(--pr-danger)" }}>
                Only {quantityText(warehouseStock,warehouseItem)} in warehouse — reduce quantity or adjust stock first.
              </p>
            )}
            {returnWarn && (
              <p className="mt-1 text-[11px]" style={{ color: "var(--pr-danger)" }}>
                Doctor only has {doctorQty} — cannot return more than that.
              </p>
            )}
          </div>

          {/* note */}
          <div>
            <label className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>
              Reason / note <span style={{ color: "var(--pr-text-muted)", fontWeight: 400 }}>(optional)</span>
            </label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={mode === "issue" ? "e.g. Sample visit, doctor request" : "e.g. Expired stock, recalled batch"}
              className="pr-input mt-1 w-full"
            />
          </div>

          {/* error */}
          {actionError && (
            <p className="text-xs px-3 py-2 rounded-lg" style={{ background: "var(--pr-danger-subtle)", color: "var(--pr-danger)" }}>
              {actionError}
            </p>
          )}

          {/* success */}
          {successMsg && (
            <p className="text-xs px-3 py-2 rounded-lg flex items-center gap-1.5" style={{ background: "color-mix(in srgb, var(--pr-success) 10%, transparent)", color: "var(--pr-success)" }}>
              ✓ {successMsg}
            </p>
          )}

          <Button
            type="submit"
            shine={mode === "issue"}
            variant={mode === "issue" ? "primary" : "secondary"}
            disabled={!canSubmit || isPending}
            className="w-full"
          >
            {isPending
              ? (mode === "issue" ? "Issuing…" : "Returning…")
              : mode === "issue"
                ? <><Package size={14} /> Issue {qty > 0 && productId ? quantityText(qty,warehouseItem) : "samples"} to doctor</>
                : <><ArrowRightLeft size={14} /> Return {qty > 0 && productId ? quantityText(qty,warehouseItem) : "samples"} to warehouse</>
            }
          </Button>
        </form>
      )}

      {/* balance table */}
      {(inventoryQ.data?.balances ?? []).length > 0 && (
        <div>
          <p className="text-[11px] uppercase tracking-wider mb-2" style={{ color: "var(--pr-text-muted)" }}>
            Current holdings at this doctor
          </p>
          <div className="rounded-xl border overflow-hidden" style={{ borderColor: "var(--pr-border)" }}>
            <table className="w-full text-xs">
              <thead>
                <tr style={{ background: "var(--pr-surface-raised)", borderBottom: "1px solid var(--pr-border)" }}>
                  <th className="px-3 py-2 text-left font-medium" style={{ color: "var(--pr-text-muted)" }}>Product</th>
                  <th className="px-3 py-2 text-right font-medium" style={{ color: "var(--pr-text-muted)" }}>At Doctor</th>
                  <th className="px-3 py-2 text-right font-medium" style={{ color: "var(--pr-text-muted)" }}>Warehouse</th>
                </tr>
              </thead>
              <tbody>
                {inventoryQ.data!.balances.map((b) => (
                  <tr key={b.id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                    <td className="px-3 py-2 font-medium" style={{ color: "var(--pr-text-primary)" }}>{b.productName}</td>
                    <td className="px-3 py-2 text-right tabular-nums" style={{ color: b.quantity <= 2 ? "var(--pr-danger)" : "var(--pr-text-primary)" }}>
                      {quantityText(b.quantity,b)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums" style={{ color: b.warehouseStock <= b.reorderThreshold ? "var(--pr-warning, orange)" : "var(--pr-text-secondary)" }}>
                      {b.warehouseStock}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ledger */}
      {(inventoryQ.data?.txns ?? []).length > 0 && (
        <div>
          <p className="text-[11px] uppercase tracking-wider mb-2" style={{ color: "var(--pr-text-muted)" }}>
            Transaction ledger
          </p>
          <div className="space-y-1.5">
            {inventoryQ.data!.txns.slice(0, 10).map((t) => (
              <div
                key={t.id}
                className="flex items-start justify-between gap-2 rounded-lg px-3 py-2"
                style={{ background: "var(--pr-surface-raised)" }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase"
                      style={{
                        background: t.type === "issue" ? "color-mix(in srgb, var(--pr-brand-500) 12%, transparent)" : "color-mix(in srgb, var(--pr-success) 12%, transparent)",
                        color: txnTone(t.type),
                      }}
                    >
                      {t.type}
                    </span>
                    <span className="text-xs font-medium" style={{ color: "var(--pr-text-primary)" }}>{t.productName}</span>
                    <span className="text-xs tabular-nums" style={{ color: "var(--pr-text-muted)" }}>{quantityText(t.quantity,t.unitSnapshot)}</span>
                  </div>
                  {t.note && (
                    <p className="text-[11px] mt-0.5 truncate" style={{ color: "var(--pr-text-muted)" }}>{t.note}</p>
                  )}
                  {t.rep && (
                    <p className="text-[11px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>by {t.rep.name}</p>
                  )}
                </div>
                <span className="text-[11px] shrink-0" style={{ color: "var(--pr-text-muted)" }}>
                  {new Date(t.createdAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}
                </span>
              </div>
            ))}
            {inventoryQ.data!.txns.length > 10 && (
              <p className="text-[11px] text-center" style={{ color: "var(--pr-text-muted)" }}>
                {inventoryQ.data!.txns.length - 10} older transactions not shown
              </p>
            )}
          </div>
        </div>
      )}

      {(inventoryQ.data?.balances ?? []).length === 0 && (inventoryQ.data?.txns ?? []).length === 0 && !inventoryQ.isLoading && (
        <p className="text-xs text-center py-2" style={{ color: "var(--pr-text-muted)" }}>
          No samples have been issued to this doctor yet.
        </p>
      )}
    </div>
  );
}

function VisitPrepCard({ doctor }: { doctor: DoctorDetail }) {
  const prep = useMemo(() => {
    const completed = doctor.visits.filter((v) => v.status === "completed");
    const lastCompleted = completed[0];
    const monthsSinceVisit = lastCompleted
      ? Math.floor((Date.now() - new Date(lastCompleted.scheduledAt).getTime()) / (30 * 24 * 60 * 60 * 1000))
      : null;

    const talkingPoints: string[] = [];
    if (monthsSinceVisit === null) {
      talkingPoints.push(`First introduction — discover ${doctor.specialty} prescribing patterns.`);
    } else if (monthsSinceVisit >= 2) {
      talkingPoints.push(`Re-engage after ${monthsSinceVisit} months — confirm continued use.`);
    } else {
      talkingPoints.push(`Recent visit ${monthsSinceVisit} month(s) ago — follow up on commitments.`);
    }
    if (doctor.tier === "A") {
      talkingPoints.push("High-value: lead with new clinical evidence.");
    } else if (doctor.tier === "C") {
      talkingPoints.push("Low-tier: keep visit short, focus on samples.");
    }
    talkingPoints.push(`Specialty focus: ${doctor.specialty}-relevant SKUs.`);

    const risk =
      monthsSinceVisit !== null && monthsSinceVisit >= 3 ? "high"
        : monthsSinceVisit === null ? "medium" : "low";

    return { talkingPoints, risk, monthsSinceVisit, visitCount: completed.length };
  }, [doctor]);

  return (
    <div className="pr-card-featured sticky top-4 p-6">
      <div className="flex items-center gap-2">
        <Sparkles size={16} style={{ color: "var(--pr-brand-600)" }} />
        <SectionEyebrow label="Visit Prep" />
      </div>
      <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        Suggested approach for your next call.
      </p>
      <div className="mt-4 flex gap-2 text-xs">
        <Badge tone={prep.risk === "high" ? "danger" : prep.risk === "medium" ? "warning" : "success"}>
          {prep.risk} churn risk
        </Badge>
        <Badge tone="brand">{prep.visitCount} completed visits</Badge>
      </div>
      <div className="mt-4">
        <div className="text-xs uppercase tracking-wider mb-2" style={{ color: "var(--pr-text-secondary)" }}>Talking points</div>
        <ul className="space-y-2 text-sm">
          {prep.talkingPoints.map((t, i) => (
            <li key={i} className="flex gap-2">
              <span style={{ color: "var(--pr-brand-600)" }}>▸</span>
              <span>{t}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-5 flex flex-col gap-2">
        <Link href={`/visits/new?doctorId=${doctor.id}`}>
          <Button magnetic shine className="w-full">Plan visit</Button>
        </Link>
        <p className="text-[11px] mt-1" style={{ color: "var(--pr-text-secondary)" }}>
          Visit prep with Avenza AI is available in the mobile app.
        </p>
      </div>
    </div>
  );
}
