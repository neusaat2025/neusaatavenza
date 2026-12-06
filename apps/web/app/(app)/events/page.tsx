"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CalendarHeart, CheckCircle2, IndianRupee, MapPin, MessageSquare,
  Plus, Search, Trash2, Edit3, UserPlus, Users2,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { RightDrawer } from "@/components/ui/RightDrawer";
import { SectionEyebrow } from "@/components/ui/SectionEyebrow";
import { SkeletonCard } from "@/components/ui/SkeletonCard";
import { SearchInput } from "@/components/ui/SearchInput";
import {
  createEvent, deleteEvent, fetchEvent, fetchEvents,
  fetchOperationalTerritories,
  fetchOperationalClientOptions,
  registerForEvent, updateEvent, updateEventRegistration,
  type CmeEvent, type CmeEventDetail, type EventRegStatus, type EventType,
} from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";
import { usePermStore } from "@/stores/permStore";

const EVENT_TYPES: EventType[] = ["cme", "camp", "conference", "rcpa_meet"];

const TYPE_LABEL: Record<EventType, string> = {
  cme: "CME", camp: "Camp", conference: "Conference", rcpa_meet: "RCPA Meet",
};
const TYPE_TONE: Record<EventType, "info" | "success" | "neutral" | "warning"> = {
  cme: "info", camp: "success", conference: "neutral", rcpa_meet: "warning",
};

const REG_STATUSES: EventRegStatus[] = ["invited", "confirmed", "attended", "no_show"];
const REG_LABEL: Record<EventRegStatus, string> = {
  invited: "Invited", confirmed: "Confirmed", attended: "Attended", no_show: "No show",
};
const REG_TONE: Record<EventRegStatus, "success" | "info" | "warning" | "neutral"> = {
  attended: "success", confirmed: "info", invited: "neutral", no_show: "warning",
};

type EditableEvent = Pick<CmeEvent, "id" | "title" | "type" | "startsAt" | "venue" | "budget" | "visibility" | "territories">;

export default function EventsPage() {
  const qc = useQueryClient();
  const role = useAuthStore((s) => s.user?.role);
  const can = usePermStore((s) => s.can);
  const canManage = can("events", "write");

  const [scope, setScope] = useState<"upcoming" | "past">("upcoming");
  const [typeFilter, setTypeFilter] = useState<EventType | "all">("all");
  const [addOpen, setAddOpen] = useState(false);
  const [editEvent, setEditEvent] = useState<EditableEvent | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const eventsQ = useQuery({ queryKey: ["events", scope], queryFn: () => fetchEvents(scope) });

  const filtered = useMemo(() => {
    const items = eventsQ.data?.items ?? [];
    return typeFilter === "all" ? items : items.filter((e) => e.type === typeFilter);
  }, [eventsQ.data, typeFilter]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="CME · camps · conferences"
        title="Events / CME"
        description="Plan medical education events, manage registrations, and track attendance."
        actions={
          canManage ? (
            <Button magnetic shine onClick={() => setAddOpen(true)}>
              <Plus size={14} /> New event
            </Button>
          ) : undefined
        }
      />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {(["upcoming", "past"] as const).map((s) => (
          <button
            key={s}
            onClick={() => setScope(s)}
            className="rounded-full border px-4 py-1.5 text-sm font-medium capitalize transition-colors"
            style={{
              borderColor: scope === s ? "var(--pr-brand-500)" : "var(--pr-border)",
              background: scope === s ? "var(--pr-brand-500)" : "transparent",
              color: scope === s ? "#fff" : "var(--pr-text-secondary)",
            }}
          >
            {s}
          </button>
        ))}
        <span className="h-4 w-px mx-1" style={{ background: "var(--pr-border)" }} />
        <button
          onClick={() => setTypeFilter("all")}
          className="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
          style={{
            borderColor: typeFilter === "all" ? "var(--pr-brand-500)" : "var(--pr-border)",
            background: typeFilter === "all" ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
            color: typeFilter === "all" ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
          }}
        >
          All types
        </button>
        {EVENT_TYPES.map((t) => (
          <button
            key={t}
            onClick={() => setTypeFilter(t)}
            className="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
            style={{
              borderColor: typeFilter === t ? "var(--pr-brand-500)" : "var(--pr-border)",
              background: typeFilter === t ? "color-mix(in srgb, var(--pr-brand-500) 10%, transparent)" : "transparent",
              color: typeFilter === t ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
            }}
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
        <span className="ml-auto text-xs" style={{ color: "var(--pr-text-muted)" }}>
          {filtered.length} event{filtered.length !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Grid */}
      {eventsQ.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          Icon={CalendarHeart}
          title={`No ${typeFilter === "all" ? "" : TYPE_LABEL[typeFilter as EventType] + " "}${scope} events`}
          description={
            canManage
              ? "Create an event then invite doctors from the detail panel."
              : "Events will appear here when scheduled by your manager."
          }
          action={
            canManage ? (
              <Button magnetic shine onClick={() => setAddOpen(true)}>
                <Plus size={14} /> New event
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((e) => (
            <EventCard key={e.id} event={e} onClick={() => setOpenId(e.id)} />
          ))}
        </div>
      )}

      {addOpen && (
        <EventFormModal
          isAdmin={role === "admin" || role === "super_admin"}
          onClose={() => setAddOpen(false)}
          onSaved={() => { qc.invalidateQueries({ queryKey: ["events"] }); setAddOpen(false); }}
        />
      )}
      {editEvent && (
        <EventFormModal
          isAdmin={role === "admin" || role === "super_admin"}
          event={editEvent}
          onClose={() => setEditEvent(null)}
          onSaved={() => { qc.invalidateQueries({ queryKey: ["events"] }); setEditEvent(null); }}
        />
      )}
      {openId && (
        <EventDetailDrawer
          id={openId}
          canManage={canManage}
          onClose={() => setOpenId(null)}
          onEdit={(e) => { setOpenId(null); setEditEvent(e); }}
        />
      )}
    </div>
  );
}

// ── Event card ────────────────────────────────────────────────────────────────

function EventCard({ event, onClick }: { event: CmeEvent; onClick: () => void }) {
  const pct = event.registrations > 0 ? Math.round((event.attended / event.registrations) * 100) : 0;
  return (
    <button
      onClick={onClick}
      className="rounded-(--pr-radius-lg) border p-5 text-left w-full transition-all"
      style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", boxShadow: "var(--pr-shadow-sm)", cursor: "pointer" }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.boxShadow = "var(--pr-shadow-md)"; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.boxShadow = "var(--pr-shadow-sm)"; }}
    >
      <div className="flex items-center justify-between gap-2">
        <Badge tone={TYPE_TONE[event.type]}>{TYPE_LABEL[event.type]}</Badge>
        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
          {new Date(event.startsAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}
        </span>
      </div>
      <h3 className="mt-3 font-semibold text-sm leading-snug" style={{ color: "var(--pr-text-primary)" }}>
        {event.title}
      </h3>
      <div className="mt-2 space-y-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        {event.venue && (
          <div className="flex items-center gap-1 truncate">
            <MapPin size={11} className="shrink-0" /> {event.venue}
          </div>
        )}
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1">
            <Users2 size={11} /> {event.attended}/{event.registrations} attended
          </span>
          {event.budget != null && (
            <span className="flex items-center gap-1">
              <IndianRupee size={11} /> {event.budget.toLocaleString("en-IN")}
            </span>
          )}
        </div>
      </div>
      {event.registrations > 0 && (
        <div className="mt-3">
          <div className="flex justify-between text-[10px] mb-1" style={{ color: "var(--pr-text-muted)" }}>
            <span>Attendance</span>
            <span className="font-semibold">{pct}%</span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--pr-border)" }}>
            <div
              className="h-full rounded-full"
              style={{
                width: `${pct}%`,
                background: pct >= 80 ? "var(--pr-success-500)" : pct >= 50 ? "var(--pr-brand-500)" : "var(--pr-warning-500)",
              }}
            />
          </div>
        </div>
      )}
    </button>
  );
}

// ── Create / Edit modal ───────────────────────────────────────────────────────

function EventFormModal({ event, isAdmin, onClose, onSaved }: {
  event?: EditableEvent;
  isAdmin: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState(event?.title ?? "");
  const [type, setType] = useState<EventType>(event?.type ?? "cme");
  const [startsAt, setStartsAt] = useState(
    event ? new Date(event.startsAt).toISOString().slice(0, 16) : ""
  );
  const [venue, setVenue] = useState(event?.venue ?? "");
  const [budget, setBudget] = useState(event?.budget?.toString() ?? "");
  const [visibility, setVisibility] = useState<"territories" | "company_wide">(event?.visibility ?? "territories");
  const [territoryIds, setTerritoryIds] = useState<string[]>(event?.territories.map((territory) => territory.id) ?? []);
  const territoriesQ = useQuery({ queryKey: ["territories", "operational", "events"], queryFn: fetchOperationalTerritories });

  const mut = useMutation({
    mutationFn: () =>
      event
        ? updateEvent(event.id, {
            title: title.trim(), type,
            startsAt: new Date(startsAt).toISOString(),
            venue: venue.trim() || null,
            budget: budget ? Number(budget) : null,
            visibility, territoryIds,
          })
        : createEvent({
            title: title.trim(), type,
            startsAt: new Date(startsAt).toISOString(),
            venue: venue.trim() || null,
            budget: budget ? Number(budget) : null,
            visibility, territoryIds,
          }),
    onSuccess: onSaved,
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={event ? "Edit event" : "New event"}
      description={event ? "Update the event details." : "Schedule a CME, camp, or conference."}
      maxWidth={480}
    >
      <div className="space-y-4">
        <Field label="Title" htmlFor="ev-title" required>
          <input
            id="ev-title" value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="pr-input" placeholder="Cardiology CME — Mumbai"
          />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Type" htmlFor="ev-type">
            <select id="ev-type" value={type} onChange={(e) => setType(e.target.value as EventType)} className="pr-input">
              {EVENT_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
          </Field>
          <Field label="Date & time" htmlFor="ev-when" required>
            <input id="ev-when" type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className="pr-input" />
          </Field>
        </div>
        <Field label="Visibility" htmlFor="ev-visibility" required>
          <select id="ev-visibility" value={visibility} onChange={(e) => setVisibility(e.target.value as "territories" | "company_wide")} className="pr-input">
            <option value="territories">Selected territories</option>
            {isAdmin && <option value="company_wide">Company-wide</option>}
          </select>
        </Field>
        {visibility === "territories" && (
          <fieldset className="rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
            <legend className="px-1 text-sm font-medium">Headquarters *</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(territoriesQ.data ?? []).map((territory) => (
                <label key={territory.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={territoryIds.includes(territory.id)} onChange={(e) => setTerritoryIds((current) => e.target.checked ? [...current, territory.id] : current.filter((id) => id !== territory.id))} />
                  {territory.name}
                </label>
              ))}
            </div>
            {territoriesQ.isError && <FormError message="Could not load your territories." />}
          </fieldset>
        )}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Venue" htmlFor="ev-venue">
            <input id="ev-venue" value={venue} onChange={(e) => setVenue(e.target.value)} className="pr-input" placeholder="Taj Lands End" />
          </Field>
          <Field label="Budget (₹)" htmlFor="ev-budget">
            <input id="ev-budget" type="number" min="0" value={budget} onChange={(e) => setBudget(e.target.value)} className="pr-input" />
          </Field>
        </div>
        {mut.isError && <FormError message={event ? "Could not update event." : "Could not create event."} />}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button magnetic shine loading={mut.isPending} disabled={!title.trim() || !startsAt || (visibility === "territories" && territoryIds.length === 0)} onClick={() => mut.mutate()}>
            {event ? "Save changes" : "Create event"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ── Detail drawer ─────────────────────────────────────────────────────────────

function EventDetailDrawer({ id, canManage, onClose, onEdit }: {
  id: string;
  canManage: boolean;
  onClose: () => void;
  onEdit: (e: EditableEvent) => void;
}) {
  const qc = useQueryClient();
  const [inviteQuery, setInviteQuery] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [expandedFeedback, setExpandedFeedback] = useState<string | null>(null);
  const [feedbackDraft, setFeedbackDraft] = useState<Record<string, string>>({});

  const q = useQuery({ queryKey: ["events", "detail", id], queryFn: () => fetchEvent(id) });
  const doctorsQ = useQuery({
    queryKey: ["doctors-search-events", inviteQuery],
    queryFn: () => fetchOperationalClientOptions("doctor", inviteQuery),
    enabled: inviteQuery.length >= 2,
  });

  const ev = q.data as CmeEventDetail | undefined;
  const registeredDoctorIds = new Set(ev?.registrations.map((r) => r.doctorId).filter(Boolean) ?? []);
  const attendedCount = ev?.registrations.filter((r) => r.status === "attended").length ?? 0;
  const totalCount = ev?.registrations.length ?? 0;
  const pct = totalCount > 0 ? Math.round((attendedCount / totalCount) * 100) : 0;

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["events", "detail", id] });
    qc.invalidateQueries({ queryKey: ["events"] });
  };

  const statusMut = useMutation({
    mutationFn: ({ regId, status }: { regId: string; status: EventRegStatus }) =>
      updateEventRegistration(regId, { status }),
    onSuccess: invalidate,
  });

  const feedbackMut = useMutation({
    mutationFn: ({ regId, feedback }: { regId: string; feedback: string }) =>
      updateEventRegistration(regId, { feedback }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["events", "detail", id] }),
  });

  const inviteMut = useMutation({
    mutationFn: (doctorId: string) => registerForEvent(id, { doctorId, status: "invited" }),
    onSuccess: () => { invalidate(); setInviteQuery(""); },
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteEvent(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["events"] }); onClose(); },
  });

  return (
    <RightDrawer
      open
      onClose={onClose}
      title={ev?.title ?? "Event"}
      description={
        ev
          ? `${TYPE_LABEL[ev.type]} · ${new Date(ev.startsAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
          : undefined
      }
      icon={<CalendarHeart size={16} />}
    >
      {q.isLoading || !ev ? (
        <div className="space-y-3">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : (
        <div className="space-y-5">

          {/* Meta — venue, principal, budget */}
          <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            {ev.venue && (
              <div className="flex items-center gap-1.5">
                <MapPin size={13} className="shrink-0" /> {ev.venue}
              </div>
            )}
            {ev.principalName && (
              <div className="flex items-center gap-1.5">
                <span style={{ color: "var(--pr-text-muted)" }}>Principal:</span> {ev.principalName}
              </div>
            )}
            {ev.budget != null && (
              <div className="flex items-center gap-1.5">
                <IndianRupee size={13} className="shrink-0" />
                <span>₹{ev.budget.toLocaleString("en-IN")} budget</span>
              </div>
            )}
          </div>

          {/* Attendance summary bar */}
          <div
            className="rounded-(--pr-radius-lg) border p-3 space-y-2"
            style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}
          >
            <div className="flex items-center justify-between text-sm">
              <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--pr-text-primary)" }}>
                <Users2 size={14} /> Attendance
              </div>
              <span className="text-xs font-semibold" style={{ color: "var(--pr-text-muted)" }}>
                {attendedCount}/{totalCount}{totalCount > 0 ? ` · ${pct}%` : ""}
              </span>
            </div>
            {totalCount > 0 && (
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: "var(--pr-border)" }}>
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${pct}%`,
                    background: pct >= 80 ? "var(--pr-success-500)" : pct >= 50 ? "var(--pr-brand-500)" : "var(--pr-warning-500)",
                  }}
                />
              </div>
            )}
          </div>

          {/* Manager actions: edit + delete */}
          {canManage && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() => onEdit({ id: ev.id, title: ev.title, type: ev.type, startsAt: ev.startsAt, venue: ev.venue, budget: ev.budget, visibility: ev.visibility, territories: ev.territories })}
              >
                <Edit3 size={13} /> Edit event
              </Button>
              {!deleteConfirm ? (
                <button
                  onClick={() => setDeleteConfirm(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors"
                  style={{ borderColor: "var(--pr-border)", color: "var(--pr-danger-500)", cursor: "pointer", background: "transparent" }}
                >
                  <Trash2 size={13} /> Delete
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium" style={{ color: "var(--pr-danger-500)" }}>Delete this event?</span>
                  <Button variant="destructive" loading={deleteMut.isPending} onClick={() => deleteMut.mutate()}>Yes, delete</Button>
                  <Button variant="ghost" onClick={() => setDeleteConfirm(false)}>Cancel</Button>
                </div>
              )}
            </div>
          )}

          {/* Invite doctor — manager only */}
          {canManage && (
            <div className="space-y-2">
              <SectionEyebrow label="Invite doctors" />
              <SearchInput size="compact" value={inviteQuery} onChange={(e) => setInviteQuery(e.target.value)} placeholder="Search by name or city (min 2 chars)…" aria-label="Search doctors to invite" />
              {inviteQuery.length >= 2 && (
                <div
                  className="rounded-(--pr-radius-lg) border divide-y max-h-48 overflow-auto"
                  style={{ borderColor: "var(--pr-border)" }}
                >
                  {doctorsQ.isLoading ? (
                    <div className="p-3 text-xs text-center" style={{ color: "var(--pr-text-muted)" }}>Searching…</div>
                  ) : (doctorsQ.data?.items ?? []).length === 0 ? (
                    <div className="p-3 text-xs text-center" style={{ color: "var(--pr-text-muted)" }}>No doctors found.</div>
                  ) : (
                    (doctorsQ.data!.items).slice(0, 8).map((d) => {
                      const alreadyInvited = registeredDoctorIds.has(d.id);
                      return (
                        <div key={d.id} className="flex items-center gap-3 p-2.5" style={{ borderColor: "var(--pr-border)" }}>
                          <div className="flex-1 min-w-0">
                            <div className="text-sm font-medium truncate" style={{ color: "var(--pr-text-primary)" }}>{d.name}</div>
                            <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{d.specialty} · {d.city}</div>
                          </div>
                          {alreadyInvited ? (
                            <span className="text-xs flex items-center gap-1" style={{ color: "var(--pr-text-muted)" }}>
                              <CheckCircle2 size={12} /> Invited
                            </span>
                          ) : (
                            <Button
                              variant="secondary"
                              loading={inviteMut.isPending}
                              onClick={() => inviteMut.mutate(d.id)}
                            >
                              <UserPlus size={12} /> Invite
                            </Button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* Registrations list */}
          <div>
            <SectionEyebrow label={`Registrations · ${totalCount}`} />
            <div className="mt-3 space-y-2">
              {totalCount === 0 ? (
                <p className="text-sm" style={{ color: "var(--pr-text-muted)" }}>
                  {canManage
                    ? "No registrations yet — use the search above to invite doctors."
                    : "No registrations yet."}
                </p>
              ) : (
                ev.registrations.map((r) => (
                  <div key={r.id} className="rounded-(--pr-radius-md) border" style={{ borderColor: "var(--pr-border)" }}>
                    <div className="flex items-center gap-3 p-3">
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-sm truncate" style={{ color: "var(--pr-text-primary)" }}>
                          {r.doctorName ?? r.repName ?? "—"}
                        </div>
                        <div className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          {r.doctorName ? "Doctor" : "Rep"}
                        </div>
                      </div>
                      <Badge tone={REG_TONE[r.status]}>{REG_LABEL[r.status]}</Badge>
                      {canManage && (
                        <>
                          <select
                            value={r.status}
                            aria-label="Change status"
                            onChange={(e) => statusMut.mutate({ regId: r.id, status: e.target.value as EventRegStatus })}
                            className="pr-input text-xs"
                            style={{ width: "auto", padding: "0.25rem 0.5rem", minWidth: 100 }}
                          >
                            {REG_STATUSES.map((s) => (
                              <option key={s} value={s}>{REG_LABEL[s]}</option>
                            ))}
                          </select>
                          <button
                            onClick={() => setExpandedFeedback(expandedFeedback === r.id ? null : r.id)}
                            title={r.feedback ? "View / edit feedback" : "Add feedback"}
                            className="p-1.5 rounded-lg transition-colors shrink-0"
                            style={{
                              color: r.feedback ? "var(--pr-brand-600)" : "var(--pr-text-muted)",
                              background: expandedFeedback === r.id ? "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)" : "transparent",
                              cursor: "pointer",
                            }}
                          >
                            <MessageSquare size={13} />
                          </button>
                        </>
                      )}
                    </div>
                    {canManage && expandedFeedback === r.id && (
                      <div
                        className="px-3 pb-3 pt-2 border-t space-y-1"
                        style={{ borderColor: "var(--pr-border)" }}
                      >
                        <label className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--pr-text-muted)" }}>
                          Post-event feedback
                        </label>
                        <textarea
                          rows={2}
                          className="pr-input w-full resize-none text-sm"
                          placeholder="Notes from this doctor / attendee…"
                          value={feedbackDraft[r.id] ?? r.feedback ?? ""}
                          onChange={(e) => setFeedbackDraft((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          onBlur={() => {
                            const text = feedbackDraft[r.id];
                            if (text !== undefined && text !== (r.feedback ?? "")) {
                              feedbackMut.mutate({ regId: r.id, feedback: text });
                            }
                          }}
                        />
                        <div className="text-[10px]" style={{ color: "var(--pr-text-muted)" }}>Saves automatically on blur</div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

        </div>
      )}
    </RightDrawer>
  );
}
