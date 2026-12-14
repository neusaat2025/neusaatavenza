"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "motion/react";
import { Clock, FileCheck2, MapPin, Undo2, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ClientApprovalFeedback } from './ClientApprovalFeedback';
import { TerritoryCombobox } from "@/components/territories/TerritoryCombobox";
import { ClientPlacementFields } from "@/components/org/ClientPlacementFields";
import type { ClientOrgPlacementInput } from "@/lib/api";
// From the leaflet-free module on purpose: importing this from the map file
// would pull Leaflet into the server bundle and break prerendering, however
// carefully the map itself is loaded with `dynamic({ ssr: false })`.
import { pointOf } from "@/components/clients/clientPoint";
import {
  type ClientFieldGroup,
  changedFieldCount,
  editableClientFieldGroups,
  fieldLabel,
  groupClientFields,
  showFieldValue,
} from "@/components/clients/clientFields";

// Leaflet touches `window` at module scope, so the map may only load in the
// browser — the same treatment every other map here gets.
const ProposedLocationMap = dynamic(
  () => import("@/components/clients/ProposedLocationMap").then((m) => m.ProposedLocationMap),
  {
    ssr: false,
    loading: () => (
      <div
        className="h-60 w-full animate-pulse rounded-xl"
        style={{ background: "var(--pr-surface-raised)" }}
      />
    ),
  },
);

export interface ApprovalRequest {
  id: string;
  reference: string;
  clientType: string;
  operation: string;
  status: string;
  submitterName: string;
  approverName: string | null;
  proposed: Record<string, unknown>;
  original: Record<string, unknown>;
  current?: Record<string, unknown>;
  reviewProposed?: Record<string, unknown>;
  changes?: Array<{
    key: string; label: string; group: string;
    previous: unknown; proposed: unknown; changed: boolean;
  }>;
  resolutionReason: string | null;
  revision: number;
  submittedAt: string;
  permittedActions: string[];
  candidates?: Array<{ id: string; name: string }>;
  history?: Array<{
    id: string; action: string; actorName: string; toName: string;
    createdAt: string; comment: string;
  }>;
}

const LABELS: Record<string, string> = {
  approve: "Approve", reject: "Reject", return: "Return for changes",
  withdraw: "Withdraw", resubmit: "Resubmit", escalate: "Escalate one level",
  assign: "Assign reviewer", copy: "Copy as new submission",
  pending: "Awaiting approval", returned: "Returned for changes",
  approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn",
};
const label = (key: string) =>
  LABELS[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (s) => s.toUpperCase());

// Values render through the shared spec, so a date or a boolean reads the same
// here as it does in the mobile sheet.
const show = showFieldValue;

/** Actions that send work back or move it on, and so have to carry a reason. */
const NEEDS_COMMENT = new Set(["reject", "return", "escalate", "assign"]);

const STATUS_TONE: Record<string, string> = {
  approved: "var(--pr-success-600)",
  rejected: "var(--pr-danger-600)",
  returned: "var(--pr-warning-600)",
};

interface Props {
  request: ApprovalRequest | null;
  busy: boolean;
  error?: string | null;
  message?: string | null;
  onClose: () => void;
  onAct: (action: string, proposed: Record<string, unknown>, comment: string, approverId?: string, geofenceRadiusMeters?: number) => void;
}

/**
 * Reviewing one client change request.
 *
 * A drawer rather than a panel appended below the table, which is what this
 * used to be: choosing a row rendered the review under every row, so deciding a
 * request meant scrolling past the queue to reach it and back up to find the
 * next one. The same shell the DCR review uses — a scrim, a right-hand sheet,
 * Escape to close.
 *
 * **Both sides of the request open this same drawer.** A rep sees their own
 * submission and needs to know what was asked of them and who holds it; the
 * approver sees the same record and needs enough to decide. Rather than two
 * screens that drift apart, the standing line states which side you are on, and
 * the buttons are whatever the server says you may do — `permittedActions` is
 * already computed per person, so the drawer never has to guess.
 */
export function ClientApprovalDrawer({ request, busy, error, message, onClose, onAct }: Props) {
  const [comment, setComment] = useState("");
  const [commentAttempted, setCommentAttempted] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [approverId, setApproverId] = useState("");
  const [radius, setRadius] = useState("");
  const [draft, setDraft] = useState<Record<string, unknown>>({});

  const open = request !== null;

  useEffect(() => {
    if (!request) return;
    setDraft(request.proposed);
    setComment("");
    setCommentAttempted(false);
    setApproverId("");
    setRadius("");
  }, [request]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const isNew = request?.operation === "create";
  const editable = request?.permittedActions.some((a) => a === "resubmit" || a === "copy") ?? false;
  const published = useMemo(
    () => (request ? (request.current ?? request.original) : {}),
    [request],
  );

  // Grouped and filtered before it reaches the markup: the raw row is around
  // thirty columns, most of them null, which is what made this section read as a
  // list of fields to expand rather than a record to review.
  const groups = useMemo(
    () => {
      if (!request) return [];
      if (!request.changes?.length) return groupClientFields(request.reviewProposed ?? request.proposed, published, isNew);
      const grouped = new Map<string, ClientFieldGroup>();
      for (const change of request.changes) {
        const group = grouped.get(change.group) ?? { title: change.group, fields: [] };
        group.fields.push({
          key: change.key,
          label: change.label,
          value: showFieldValue(change.proposed),
          previous: change.changed ? showFieldValue(change.previous) : null,
          changed: change.changed,
        });
        grouped.set(change.group, group);
      }
      return [...grouped.values()];
    },
    [request, published, isNew],
  );
  const changes = changedFieldCount(groups);

  /** The fields a submitter may type into, when this request is theirs to fix. */
  const editGroups = useMemo(
    () => (request && editable ? editableClientFieldGroups(request.proposed) : []),
    [request, editable],
  );

  const proposedPoint = pointOf(request?.proposed);
  const currentPoint = isNew ? null : pointOf(published);

  useEffect(() => {
    if (!error) return;
    errorRef.current?.focus();
  }, [error]);

  /// Who is waiting on whom, said in a sentence rather than left to be inferred
  /// from two names either side of an arrow.
  const standing = useMemo(() => {
    if (!request) return null;
    const acts = request.permittedActions;
    const mine = acts.includes("approve") || acts.includes("reject");
    const waiting = request.status === "pending";
    if (mine && waiting) {
      return {
        icon: <FileCheck2 size={16} />,
        text: `Waiting on you. ${request.submitterName} submitted this for your approval.`,
        tone: "var(--pr-brand-600)",
      };
    }
    if (acts.includes("resubmit")) {
      return {
        icon: <Undo2 size={16} />,
        text: "Returned to you for changes. Update it and send it back.",
        tone: "var(--pr-warning-600)",
      };
    }
    if (waiting) {
      return {
        icon: <Clock size={16} />,
        text: `Waiting on ${request.approverName ?? "an administrator"}. You will be told when it is decided.`,
        tone: "var(--pr-text-secondary)",
      };
    }
    return {
      icon: <UserCheck size={16} />,
      text: `Decided by ${request.approverName ?? "an administrator"}. No action is needed.`,
      tone: "var(--pr-text-secondary)",
    };
  }, [request]);

  /**
   * One label and its value, side by side.
   *
   * A two-column row rather than label-above-value: a column of aligned labels
   * can be skimmed for the field you came to check, which a stack of blocks
   * cannot. A changed row is tinted and keeps the published value struck through
   * directly above the proposed one, because the two only mean anything read
   * together.
   */
  function readRow(f: { key: string; label: string; value: string; previous: string | null; changed: boolean }) {
    return (
      <div
        key={f.key}
        className="grid grid-cols-[9rem_1fr] gap-3 border-b px-3 py-2 last:border-b-0"
        style={{
          borderColor: "var(--pr-border)",
          background: f.changed ? "var(--pr-warning-subtle)" : "transparent",
        }}
      >
        <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {f.label}
        </span>
        <span className="min-w-0 text-right">
          {f.previous !== null && (
            <span
              className="block text-xs line-through"
              style={{ color: "var(--pr-text-secondary)" }}
            >
              {f.previous}
            </span>
          )}
          <span className={`block text-sm break-words ${f.changed ? "font-semibold" : ""}`}>
            {f.value}
          </span>
        </span>
      </div>
    );
  }

  /** The same field, as something a submitter can rewrite. */
  function editRow(key: string) {
    const value = draft[key];
    return (
      <label key={key} className="block">
        <span className="pr-field-label">{fieldLabel(key)}</span>
        {typeof value === "boolean" ? (
          <select
            aria-label={fieldLabel(key)}
            className="pr-input mt-1"
            value={String(value)}
            onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value === "true" }))}
          >
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        ) : (
          <input
            aria-label={fieldLabel(key)}
            className="pr-input mt-1"
            type={typeof value === "number" ? "number" : "text"}
            step="any"
            value={value == null ? "" : String(value)}
            onChange={(e) =>
              setDraft((d) => ({
                ...d,
                [key]:
                  typeof d[key] === "number"
                    ? e.target.value === "" ? null : Number(e.target.value)
                    : e.target.value,
              }))
            }
          />
        )}
      </label>
    );
  }

  return (
    <AnimatePresence>
      {open && request && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/50"
            aria-hidden
          />
          <motion.aside
            initial={{ x: 560 }}
            animate={{ x: 0 }}
            exit={{ x: 560 }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            className="fixed top-0 right-0 bottom-0 z-50 flex w-full flex-col sm:w-140"
            style={{ background: "var(--pr-surface)" }}
            role="dialog"
            aria-modal="true"
            aria-label="Client change request"
          >
            <header
              className="flex h-14 shrink-0 items-center justify-between border-b px-5"
              style={{ borderColor: "var(--pr-border)" }}
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">
                  {show(request.proposed.name)}
                </p>
                <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  {label(request.clientType)} · {isNew ? "New client" : "Edit"} ·{" "}
                  {request.reference}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className="text-xs font-medium"
                  style={{ color: STATUS_TONE[request.status] ?? "var(--pr-text-secondary)" }}
                >
                  {label(request.status)}
                </span>
                <Button variant="secondary" onClick={onClose}>Close</Button>
              </div>
            </header>

            <div className="flex-1 space-y-5 overflow-auto p-5">
              {standing && (
                <p
                  className="flex items-start gap-2 rounded-lg p-3 text-sm"
                  style={{ background: "var(--pr-surface-raised)", color: standing.tone }}
                >
                  <span className="mt-0.5 shrink-0">{standing.icon}</span>
                  {standing.text}
                </p>
              )}

              {request.resolutionReason && (
                <p className="rounded-lg border p-3 text-sm" style={{ borderColor: "var(--pr-border)" }}>
                  {request.resolutionReason}
                </p>
              )}

              {proposedPoint && (
                <section>
                  <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                    <MapPin size={15} /> Location
                  </h3>
                  <ProposedLocationMap proposed={proposedPoint} current={currentPoint} />
                </section>
              )}

              <section>
                <div className="mb-2 flex items-center gap-2">
                  <h3 className="text-sm font-semibold">
                    {isNew ? "Proposed details" : "Details"}
                  </h3>
                  {!isNew && (
                    <span
                      className="rounded px-1.5 py-0.5 text-xs font-medium"
                      style={
                        changes === 0
                          ? { background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }
                          : { background: "var(--pr-warning-subtle)", color: "var(--pr-warning-600)" }
                      }
                    >
                      {changes === 0 ? "No changes" : `${changes} change${changes === 1 ? "" : "s"}`}
                    </span>
                  )}
                </div>

                {/* Changed fields stay inside their groups rather than being
                    hoisted into a diff block. An address that gained a pincode
                    is judged against the rest of the address; the count above
                    says how many moved and each row carries its own marker. */}
                {groups.length === 0 && (
                  <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                    This request carries no details.
                  </p>
                )}
                <div className="space-y-4">
                  {groups.map((group) => (
                    <div key={group.title}>
                      <p className="pr-field-label mb-1">{group.title}</p>
                      <div
                        className="overflow-hidden rounded-lg border"
                        style={{ borderColor: "var(--pr-border)" }}
                      >
                        {group.fields.map(readRow)}
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {editable && (
                <section>
                  <h3 className="mb-2 text-sm font-semibold">Edit before sending back</h3>
                  <div className="space-y-4">
                    {editGroups.map((group) => (
                      <div key={group.title}>
                        <p className="pr-field-label mb-1">{group.title}</p>
                        <div className="grid gap-3 sm:grid-cols-2">
                          {group.keys.map(editRow)}
                        </div>
                      </div>
                    ))}
                    <label className="block">
                      <span className="pr-field-label">Headquarter</span>
                      <TerritoryCombobox
                        value={String(draft.territoryId ?? "")}
                        onChange={(territoryId) => setDraft((d) => ({ ...d, territoryId, orgPlacement: null }))}
                      />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <ClientPlacementFields
                        territoryId={String(draft.territoryId ?? "")}
                        value={(draft.orgPlacement ?? null) as ClientOrgPlacementInput}
                        onChange={(orgPlacement) => setDraft((current) => ({ ...current, orgPlacement }))}
                        deferred
                      />
                    </div>
                  </div>
                </section>
              )}

              {request.history && request.history.length > 0 && (
                <section>
                  <h3 className="mb-2 text-sm font-semibold">History</h3>
                  <ol className="space-y-3">
                    {request.history.map((h) => {
                      // The comment column carries a JSON snapshot for machine
                      // entries and plain text for the rest, so both shapes have
                      // to survive.
                      let text = h.comment ?? "";
                      try {
                        const parsed = JSON.parse(text);
                        text = parsed.text ?? "";
                      } catch {
                        // Plain text: keep it as written.
                      }
                      return (
                        <li
                          key={h.id}
                          className="border-l-2 pl-3 text-sm"
                          style={{ borderColor: "var(--pr-border)" }}
                        >
                          <p className="font-medium">
                            {label(h.action)} · {h.actorName}
                            {h.toName ? ` → ${h.toName}` : ""}
                          </p>
                          <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                            {new Date(h.createdAt).toLocaleString()}
                          </p>
                          {text && <p className="mt-1">{text}</p>}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              )}
            </div>

            {(error || message) && <div className="shrink-0 px-5 pb-3">
              <ClientApprovalFeedback error={error} message={message} errorRef={errorRef} />
            </div>}
            {request.permittedActions.length > 0 && (
              <footer
                className="shrink-0 space-y-3 border-t p-5"
                style={{ borderColor: "var(--pr-border)" }}
              >
                {request.permittedActions.includes("assign") && (
                  <label className="block text-xs font-semibold">
                    Assign reviewer
                    <select
                      className="pr-input mt-1"
                      value={approverId}
                      onChange={(e) => setApproverId(e.target.value)}
                    >
                      <option value="">Select an eligible reviewer</option>
                      {request.candidates?.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                {request.permittedActions.includes("approve") && (isNew || request.proposed.latitude != null) && (
                  <label className="block text-xs font-semibold">
                    Radius on approval (optional)
                    <input
                      type="number" min={25} max={5000} step={5} className="pr-input mt-1"
                      value={radius} onChange={(e) => setRadius(e.target.value)}
                      placeholder={`Leave blank to keep ${String(request.proposed.geofenceRadiusMeters ?? published.geofenceRadiusMeters ?? "the current radius")} m`}
                    />
                    <span className="mt-1 block font-normal" style={{ color: "var(--pr-text-secondary)" }}>
                      Managers and admins can widen or tighten the check-in radius (25–5,000 m) while approving.
                    </span>
                  </label>
                )}
                <label className="block text-xs font-semibold">
                  Comment (optional for approval; required for other decisions)
                  <textarea
                    ref={commentRef}
                    className="pr-input mt-1"
                    maxLength={2000}
                    rows={2}
                    value={comment}
                    aria-required="false"
                    aria-invalid={commentAttempted && !comment.trim()}
                    onChange={(e) => {
                      setComment(e.target.value);
                      if (e.target.value.trim()) setCommentAttempted(false);
                    }}
                    placeholder="Optional for approval; give a reason when returning or rejecting"
                  />
                  {commentAttempted && !comment.trim() && (
                    <span role="alert" className="mt-1 block text-xs" style={{ color: "var(--pr-danger-600)" }}>
                      Reason or comment is required
                    </span>
                  )}
                </label>
                <div className="flex flex-wrap gap-2">
                  {request.permittedActions.map((a) => (
                    <Button
                      key={a}
                      variant={a === "approve" || a === "resubmit" ? "primary" : "secondary"}
                      disabled={
                        busy ||
                        (a === "assign" && !approverId)
                      }
                      onClick={() => {
                        if (NEEDS_COMMENT.has(a) && !comment.trim()) {
                          setCommentAttempted(true);
                          commentRef.current?.focus();
                          return;
                        }
                        onAct(a, draft, comment.trim(), approverId || undefined,
                          a === "approve" && radius.trim() ? Number(radius) : undefined);
                      }}
                    >
                      {label(a)}
                    </Button>
                  ))}
                </div>
              </footer>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
