"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  Building2,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Mail,
  MapPin,
  Phone,
  Plus,
  Upload,
  Users,
  X,
} from "lucide-react";
import { fetchDoctors, fetchDoctorList, type Doctor } from "@/lib/api";
import { ClientBulkUpload } from "@/components/clients/ClientBulkUpload";
import { ClientPlacementBulkUpload } from "@/components/clients/ClientPlacementBulkUpload";
import { ClientPlacementFilters, type PlacementFilterValue } from "@/components/org/ClientPlacementFilters";
import { LocationPendingBadge, LocationPendingToggle } from "@/components/clients/LocationPending";
import { usePermStore } from "@/stores/permStore";
import { api } from "@/lib/apiClient";
import { QuickCustomerOrder } from "@/components/orders/QuickCustomerOrder";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { Pagination } from "@/components/ui/Pagination";
import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { PageHeader } from "@/components/ui/PageHeader";
import { SearchInput } from "@/components/ui/SearchInput";
import { duration, seconds } from "@/lib/tokens";
import { clientPlacementPath } from "@/lib/clientPlacement";

/* ---------- types ---------- */
const potentialTone: Record<Doctor["potential"], "success" | "warning" | "neutral"> = {
  A: "success",
  B: "warning",
  C: "neutral",
};

interface DoctorDetail {
  id: string;
  name: string;
  specialty: string;
  qualification?: string | null;
  hospital: string | null;
  city: string;
  state: string | null;
  tier: "A" | "B" | "C";
  phone: string | null;
  email: string | null;
  notes: string | null;
  lastVisitAt: string | null;
  visits: Array<{
    id: string;
    scheduledAt: string;
    status: "planned" | "in_progress" | "completed" | "missed";
    notes: string | null;
    rep: { id: string; name: string } | null;
  }>;
}

const visitStatusTone = (s: string): "success" | "danger" | "info" | "neutral" =>
  s === "completed" ? "success" : s === "missed" ? "danger" : s === "in_progress" ? "info" : "neutral";

const fmtDate = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

/* ---------- columns ---------- */
const columns: Column<Doctor>[] = [
  {
    id: "name",
    header: "Doctor",
    sortValue: (r) => r.name,
    accessor: (r) => (
      <div>
        <div className="flex flex-wrap items-center gap-1.5 font-medium" style={{ color: "var(--pr-text-primary)" }}>
          {r.name}
          {r.latitude == null && <LocationPendingBadge />}
        </div>
        <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{r.hospital}</div>
      </div>
    ),
  },
  { id: "qualification", header: "Qualification", sortValue: r => r.qualification ?? "", accessor: r => r.qualification || "—" },
  { id: "spec", header: "Specialty", sortValue: (r) => r.specialty ?? "", accessor: (r) => r.specialty || "—" },
  {
    id: "city", header: "City / Placement", sortValue: (r) => r.city ?? "",
    accessor: (r) => (
      <div>
        <div>{r.city || "—"}</div>
        <div className="text-[10px] mt-0.5" style={{ color: "var(--pr-text-muted)" }}>
          {clientPlacementPath(r.headquarter, r.orgPlacement)}
        </div>
      </div>
    ),
  },
  {
    id: "potential",
    header: "Potential",
    sortValue: (r) => r.potential,
    accessor: (r) => <Badge tone={potentialTone[r.potential]}>{r.potential}-class</Badge>,
  },
  { id: "last", header: "Last visit", sortValue: (r) => r.lastVisit, accessor: (r) => r.lastVisit },
];

/* ---------- page ---------- */
export default function DoctorsPage() {
  return (
    <Suspense fallback={<DoctorsPageFallback />}>
      <DoctorsPageContent />
    </Suspense>
  );
}

function DoctorsPageFallback() {
  return (
    <div className="space-y-6">
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">Doctor universe</div>
          <h1 className="pr-page-title">Doctors</h1>
        </div>
      </div>
    </div>
  );
}

function DoctorsPageContent() {
  const searchParams = useSearchParams();
  const created = searchParams.get("created") === "1";
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [bulkOpen, setBulkOpen] = useState(false);
  // Bulk import publishes directly, so it is offered to `full` access only.
  const canImport = usePermStore((s) => s.can)("doctors", "full");

  // Search and filters. `fetchDoctorList` and `GET /doctors` already accepted
  // all three — the page simply never sent them and offered no controls, so a
  // territory of several hundred doctors could only be paged through 25 at a
  // time. Filtering is server-side for the same reason: narrowing one page of
  // a paginated result would silently hide matches on every other page.
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [tierFilter, setTierFilter] = useState<"A" | "B" | "C" | "">("");
  const [specialtyFilter, setSpecialtyFilter] = useState("");
  const [locationPending, setLocationPending] = useState(false);
  const [placementFilter, setPlacementFilter] = useState<PlacementFilterValue>({ headquarterId: "", routeId: "", areaId: "" });
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function handleSearch(value: string) {
    setQ(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { setDebouncedQ(value); setPage(1); }, 350);
  }

  // A timer that fires after unmount would setState on a dead component.
  useEffect(() => () => clearTimeout(searchTimer.current), []);

  const hasFilters = q.trim() !== "" || tierFilter !== "" || specialtyFilter !== "" || locationPending
    || !!placementFilter.headquarterId || !!placementFilter.routeId || !!placementFilter.areaId;

  // Specialties come from the doctor universe, not from the current page —
  // otherwise the option list would change every time the user paged.
  const { data: allDoctors } = useQuery({
    queryKey: ["doctors", "specialty-options"],
    queryFn: fetchDoctors,
    staleTime: 5 * 60_000,
  });
  const specialtyOptions = useMemo(() => {
    const distinct = [...new Set((allDoctors ?? []).map((d) => d.specialty)
      .filter((value): value is string => Boolean(value)))].sort();
    return [{ value: "", label: "All specialties" }, ...distinct.map((s) => ({ value: s, label: s }))];
  }, [allDoctors]);

  const { data, isLoading } = useQuery({
    queryKey: ["doctors", "list", page, debouncedQ, tierFilter, specialtyFilter, locationPending, placementFilter],
    queryFn: () => fetchDoctorList({
      page,
      limit: 25,
      search: debouncedQ || undefined,
      tier: tierFilter || undefined,
      specialty: specialtyFilter || undefined,
      location: locationPending ? "missing" : undefined,
      headquarterId: placementFilter.headquarterId || undefined,
      routeId: placementFilter.routeId || undefined,
      areaId: placementFilter.areaId || undefined,
    }),
    placeholderData: (prev) => prev,
  });


  return (
    <>
      <div className="space-y-6">
        {created && (
          <div className="pr-alert pr-alert-success">
            <CheckCircle2 size={18} className="pr-alert-icon" />
            <div className="text-sm">
              <div className="font-semibold" style={{ color: "var(--pr-text-primary)" }}>Doctor created</div>
              <div style={{ color: "var(--pr-text-secondary)" }}>
                The doctor is now available for visit planning and route coverage.
              </div>
            </div>
          </div>
        )}
        <PageHeader
          eyebrow="Doctor universe · Coverage ready"
          title="Doctors"
          description="Your assigned doctor universe across Headquarters, Routes and Areas."
          actions={
            <div className="flex items-center gap-2">
              {canImport && (
                <>
                  <ClientPlacementBulkUpload type="doctor" />
                  <Button variant="secondary" size="lg" onClick={() => setBulkOpen(true)}>
                    <Upload size={15} /> Bulk upload
                  </Button>
                </>
              )}
              <Link href="/doctors/new">
                <Button magnetic shine size="lg"><Plus size={15} /> Add Doctor</Button>
              </Link>
            </div>
          }
        />
        <div className="pr-toolbar justify-between flex-wrap gap-2">
          <SectionEyebrow label="Directory" />

          <div className="flex items-center gap-2 flex-wrap">
            <Select
              options={[
                { value: "", label: "All categories" },
                { value: "A", label: "Category A" },
                { value: "B", label: "Category B" },
                { value: "C", label: "Category C" },
              ]}
              value={tierFilter}
              onChange={(v) => { setTierFilter(v as "A" | "B" | "C" | ""); setPage(1); }}
              placeholder="All categories"
              className="w-36"
            />

            <Select
              options={specialtyOptions}
              value={specialtyFilter}
              onChange={(v) => { setSpecialtyFilter(v); setPage(1); }}
              placeholder="All specialties"
              searchable
              className="w-44"
            />

            <LocationPendingToggle checked={locationPending} onChange={(next) => { setLocationPending(next); setPage(1); }} />

            <ClientPlacementFilters value={placementFilter} onChange={(next) => { setPlacementFilter(next); setPage(1); }} />

            <SearchInput
              containerClassName="w-56"
              size="compact"
              placeholder="Search name, hospital…"
              aria-label="Search doctors"
              value={q}
              onChange={(e) => handleSearch(e.target.value)}
              onClear={() => handleSearch("")}
            />

            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setQ(""); setDebouncedQ(""); setTierFilter(""); setSpecialtyFilter(""); setLocationPending(false);
                  setPlacementFilter({ headquarterId: "", routeId: "", areaId: "" }); setPage(1);
                }}
                className="text-xs font-medium hover:underline"
                style={{ color: "var(--pr-brand-600)" }}
              >
                Clear
              </button>
            )}

            <Badge tone="neutral">{data?.total ?? 0} doctors</Badge>
          </div>
        </div>
        <DataTable
          columns={columns}
          data={data?.items ?? []}
          isLoading={isLoading}
          rowKey={(r) => r.id}
          emptyIcon={Users}
          emptyTitle="No doctors yet"
          emptyDescription="Once doctors are assigned to your Headquarter, they'll appear here."
          emptyAction={
            <Link href="/doctors/new">
              <Button size="lg">Add your first doctor</Button>
            </Link>
          }
          onRowClick={(row) => setSelectedId(row.id)}
        />
        {(data?.totalPages ?? 1) > 1 && (
          <Pagination
            page={page}
            pageCount={data?.totalPages ?? 1}
            onPageChange={setPage}
            totalItems={data?.total}
            pageSize={25}
          />
        )}
      </div>

      <DoctorDrawer doctorId={selectedId} onClose={() => setSelectedId(null)} />

      <ClientBulkUpload type="doctor" open={bulkOpen} onClose={() => setBulkOpen(false)} />
    </>
  );
}

/* ---------- drawer ---------- */
function DoctorDrawer({ doctorId, onClose }: { doctorId: string | null; onClose: () => void }) {
  const open = doctorId !== null;
  const ref = useRef<HTMLElement>(null);

  useFocusTrap(ref as React.RefObject<HTMLElement>, open, onClose);

  useEffect(() => {
    // reset scroll when a different doctor is opened
  }, [doctorId]);

  const { data, isLoading } = useQuery({
    queryKey: ["doctor", doctorId],
    queryFn: () => api<DoctorDetail>(`/doctors/${doctorId}`),
    enabled: open,
    staleTime: 30_000,
  });

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: seconds(duration.fast) }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/50"
            style={{ pointerEvents: open ? "auto" : "none" }}
            aria-hidden
          />

          {/* panel */}
          <motion.aside
            ref={ref}
            initial={{ x: 480 }}
            animate={{ x: 0 }}
            exit={{ x: 480 }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            className="fixed top-0 right-0 bottom-0 z-50 w-full sm:w-120 flex flex-col"
            style={{ background: "var(--pr-surface)", pointerEvents: open ? "auto" : "none" }}
            role="dialog"
            aria-modal="true"
            aria-label="Doctor details"
          >
            {/* header */}
            <div
              className="flex items-center justify-between px-5 h-14 border-b shrink-0"
              style={{ borderColor: "var(--pr-border)" }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <ClipboardList size={18} style={{ color: "var(--pr-brand-600)" }} />
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">
                    {data ? data.name : "Doctor"}
                  </div>
                  {data && (
                    <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                      {data.qualification && <span>{data.qualification} · </span>}{data.specialty}{data.hospital ? ` · ${data.hospital}` : ""}
                    </div>
                  )}
                </div>
                {data && (
                  <Badge tone={potentialTone[data.tier]}>{data.tier}-class</Badge>
                )}
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={onClose}
                className="p-2 rounded-md hover:bg-(--pr-surface-raised)"
              >
                <X size={18} />
              </button>
            </div>

            {/* body */}
            <div className="flex-1 overflow-y-auto p-5">
              {isLoading || !data ? (
                <div className="space-y-3">
                  <Skeleton className="h-6 w-40" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
              ) : (
                <div className="space-y-5">
                  {/* quick facts */}
                  <div className="divide-y" style={{ borderColor: "var(--pr-border)" }}>
                    <InfoRow icon={Building2} label="Hospital" value={data.hospital ?? "—"} />
                    <InfoRow
                      icon={MapPin}
                      label="Location"
                      value={[data.city, data.state].filter(Boolean).join(", ") || "—"}
                    />
                    <InfoRow
                      icon={Phone}
                      label="Phone"
                      value={
                        data.phone
                          ? <a href={`tel:${data.phone}`} className="hover:underline" style={{ color: "var(--pr-brand-600)" }}>{data.phone}</a>
                          : "—"
                      }
                    />
                    <InfoRow
                      icon={Mail}
                      label="Email"
                      value={
                        data.email
                          ? <a href={`mailto:${data.email}`} className="hover:underline" style={{ color: "var(--pr-brand-600)" }}>{data.email}</a>
                          : "—"
                      }
                    />
                    <InfoRow
                      icon={Calendar}
                      label="Last visit"
                      value={data.lastVisitAt ? fmtDate(data.lastVisitAt) : "Never"}
                    />
                  </div>

                  {/* notes */}
                  {data.notes && (
                    <div>
                      <div className="text-xs  mb-1.5" style={{ color: "var(--pr-text-muted)" }}>
                        Notes
                      </div>
                      <div
                        className="rounded-md px-3 py-2.5 text-sm whitespace-pre-wrap"
                        style={{ background: "var(--pr-surface-raised)", color: "var(--pr-text-primary)" }}
                      >
                        {data.notes}
                      </div>
                    </div>
                  )}

                  {/* recent visits */}
                  <div>
                    <div className="text-xs  mb-2" style={{ color: "var(--pr-text-muted)" }}>
                      Recent visits ({data.visits.length})
                    </div>
                    {data.visits.length === 0 ? (
                      <div className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                        No visits recorded yet.
                      </div>
                    ) : (
                      <ul className="space-y-1.5">
                        {data.visits.slice(0, 5).map((v) => (
                          <li key={v.id}>
                            <Link
                              href={`/visits/${v.id}`}
                              onClick={onClose}
                              className="flex items-center justify-between rounded-md px-3 py-2.5 transition-colors"
                              style={{ background: "var(--pr-surface-raised)" }}
                            >
                              <div className="min-w-0">
                                <div className="text-sm font-medium" style={{ color: "var(--pr-text-primary)" }}>
                                  {fmtDate(v.scheduledAt)}
                                </div>
                                {v.rep && (
                                  <div className="text-xs mt-0.5" style={{ color: "var(--pr-text-secondary)" }}>
                                    by {v.rep.name}
                                  </div>
                                )}
                              </div>
                              <Badge tone={visitStatusTone(v.status)}>
                                {v.status.replace("_", " ")}
                              </Badge>
                            </Link>
                          </li>
                        ))}
                        {data.visits.length > 5 && (
                          <li className="text-xs text-center pt-1" style={{ color: "var(--pr-text-muted)" }}>
                            +{data.visits.length - 5} more on the full profile
                          </li>
                        )}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* footer */}
            <div
              className="border-t px-5 py-3 flex items-center justify-between gap-3 shrink-0"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
            >
              <Button variant="ghost" onClick={onClose}>Close</Button>
              <div className="flex items-center gap-2">
                {data && (
                  <>
                    <Link href={`/visits/new?doctorId=${data.id}`} onClick={onClose}>
                      <Button variant="secondary">
                        <Plus size={14} /> Plan visit
                      </Button>
                    </Link>
                    <QuickCustomerOrder id={data.id} name={data.name} />
                    <Link href={`/doctors/${data.id}`} onClick={onClose}>
                      <Button shine>
                        View / Edit <ArrowRight size={14} />
                      </Button>
                    </Link>
                  </>
                )}
              </div>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

/* ---------- shared ---------- */
function InfoRow({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ElementType;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 py-2">
      <Icon size={15} className="mt-0.5 shrink-0" style={{ color: "var(--pr-text-muted)" }} />
      <div className="min-w-0 flex-1">
        <div className="text-xs " style={{ color: "var(--pr-text-muted)" }}>
          {label}
        </div>
        <div className="text-sm mt-0.5" style={{ color: "var(--pr-text-primary)" }}>{value}</div>
      </div>
    </div>
  );
}
