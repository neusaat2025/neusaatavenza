"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { useToast } from "@/components/ui/Toast";
import {
  fetchClientLocation, resetWideRadiuses, saveClientLocation, RADIUS_MAX, RADIUS_MIN,
  type ClientKind, type ClientLocationPolicy,
} from "@/lib/clientLocation";

const KINDS: Array<{ kind: ClientKind; label: string }> = [
  { kind: "doctor", label: "Doctors" },
  { kind: "chemist", label: "Chemists" },
  { kind: "stockist", label: "Stockists" },
  { kind: "farm", label: "Farms" },
];

function Choice<T extends string>({ name, value, current, onChange, title, detail }: {
  name: string; value: T; current: T; onChange: (v: T) => void; title: string; detail: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-(--pr-radius-md) border p-3" style={{ borderColor: current === value ? "var(--pr-brand-500)" : "var(--pr-border)" }}>
      <input type="radio" name={name} checked={current === value} onChange={() => onChange(value)} className="mt-1" />
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs" style={{ color: "var(--pr-text-secondary)" }}>{detail}</span>
      </span>
    </label>
  );
}

/**
 * Client location rules for this company only: who sets a client's radius,
 * the default radius per client type, and whether a check-in outside the
 * radius is refused or accepted for review.
 */
export function ClientLocationPanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["admin", "client-location"], queryFn: fetchClientLocation });
  const [draft, setDraft] = useState<ClientLocationPolicy | null>(null);
  const [reason, setReason] = useState("");
  const [resetReason, setResetReason] = useState("");
  useEffect(() => { if (q.data && !draft) setDraft(q.data.clientLocation); }, [q.data, draft]);

  const save = useMutation({
    mutationFn: () => saveClientLocation(draft!, reason.trim()),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "client-location"], data);
      qc.invalidateQueries({ queryKey: ["field-days", "config"] });
      setDraft(data.clientLocation);
      setReason("");
      toast({ tone: "success", title: "Client location rules saved", description: "The mobile app picks them up the next time it opens." });
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't save", description: err instanceof Error ? err.message : "Request failed" }),
  });
  const reset = useMutation({
    mutationFn: () => resetWideRadiuses(resetReason.trim()),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "client-location"], data);
      setResetReason("");
      const total = Object.values(data.reset).reduce((a, b) => a + b, 0);
      toast({ tone: "success", title: `${total} client radius${total === 1 ? "" : "es"} set to the default` });
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't reset", description: err instanceof Error ? err.message : "Request failed" }),
  });

  if (!draft) return <div className="pr-panel p-5 lg:col-span-2 text-sm">Loading client location rules…</div>;
  const saved = q.data!.clientLocation;
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const radiusErrors = KINDS.filter(({ kind }) => !Number.isInteger(draft.defaultRadius[kind]) || draft.defaultRadius[kind] < RADIUS_MIN || draft.defaultRadius[kind] > RADIUS_MAX);
  const accuracyBad = !Number.isInteger(draft.blockMaxAccuracy) || draft.blockMaxAccuracy < 20 || draft.blockMaxAccuracy > 200;
  const wide = q.data!.aboveDefault;
  const wideTotal = Object.values(wide).reduce((a, b) => a + b, 0);
  const set = (patch: Partial<ClientLocationPolicy>) => setDraft({ ...draft, ...patch });

  return (
    <div className="pr-panel space-y-5 p-5 lg:col-span-2">
      <div className="flex items-center gap-2">
        <MapPin size={18} aria-hidden style={{ color: "var(--pr-brand-600)" }} />
        <h2 className="text-base font-semibold">Client location rules</h2>
      </div>
      <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        How the pin and radius of a doctor, chemist, stockist or farm are set, and what happens when someone checks in
        away from it. These rules apply to this company only.
      </p>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Who sets the radius</h3>
        <div className="grid gap-2 md:grid-cols-2">
          <Choice name="radiusEditBy" value="everyone" current={draft.radiusEditBy} onChange={(v) => set({ radiusEditBy: v })}
            title="Anyone who adds the client" detail="Reps place the pin and choose the radius. Their changes go to their manager for approval." />
          <Choice name="radiusEditBy" value="managers" current={draft.radiusEditBy} onChange={(v) => set({ radiusEditBy: v })}
            title="Only managers and admins" detail="Reps place the pin only. The default radius below is applied; a manager can widen it, including while approving." />
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Default radius</h3>
        <div className="grid gap-3 sm:grid-cols-4">
          {KINDS.map(({ kind, label }) => (
            <Field key={kind} label={label} htmlFor={`radius-${kind}`} error={radiusErrors.some((r) => r.kind === kind) ? `${RADIUS_MIN}–${RADIUS_MAX} m` : null}>
              <div className="flex items-center gap-2">
                <input id={`radius-${kind}`} type="number" min={RADIUS_MIN} max={RADIUS_MAX} step={5} className="pr-input w-full"
                  value={draft.defaultRadius[kind]}
                  onChange={(e) => set({ defaultRadius: { ...draft.defaultRadius, [kind]: Number(e.target.value) } })} />
                <span className="text-sm">m</span>
              </div>
            </Field>
          ))}
        </div>
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          Phone GPS is usually good to 10–20 m outdoors and worse indoors, and a reading gets the benefit of its own
          accuracy. 50–100 m suits most clinics; less than 50 m may refuse people who are really there.
        </p>
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Check-in outside the radius</h3>
        <div className="grid gap-2 md:grid-cols-2">
          <Choice name="outsideRadius" value="warn" current={draft.outsideRadius} onChange={(v) => set({ outsideRadius: v })}
            title="Allow, and mark for review" detail="The rep sees a warning and can continue. The visit is flagged and the manager is told." />
          <Choice name="outsideRadius" value="block" current={draft.outsideRadius} onChange={(v) => set({ outsideRadius: v })}
            title="Don't allow" detail="The check-in is refused. If the pin is wrong, the rep asks for it to be corrected." />
        </div>
        {draft.outsideRadius === "block" && (
          <Field label="GPS accuracy needed to check in" htmlFor="block-accuracy" error={accuracyBad ? "20–200 m" : null}
            hint="A reading less precise than this is refused with “move outdoors and try again”, so a vague reading can't pass any radius.">
            <div className="flex max-w-40 items-center gap-2">
              <input id="block-accuracy" type="number" min={20} max={200} step={5} className="pr-input w-full"
                value={draft.blockMaxAccuracy} onChange={(e) => set({ blockMaxAccuracy: Number(e.target.value) })} />
              <span className="text-sm">m</span>
            </div>
          </Field>
        )}
      </div>

      {dirty && (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Reason for the change" htmlFor="client-location-reason" className="min-w-64 flex-1">
            <input id="client-location-reason" className="pr-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Company asked for strict check-ins" />
          </Field>
          <Button onClick={() => save.mutate()} loading={save.isPending} disabled={reason.trim().length < 3 || radiusErrors.length > 0 || accuracyBad}>Save rules</Button>
          <Button variant="ghost" onClick={() => setDraft(saved)}>Cancel</Button>
        </div>
      )}

      {wideTotal > 0 && (
        <div className="space-y-2 rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)" }}>
          <p className="text-sm">
            {wideTotal} client{wideTotal === 1 ? " has" : "s have"} a radius wider than the saved default
            ({KINDS.filter(({ kind }) => wide[kind] > 0).map(({ kind, label }) => `${label.toLowerCase()} ${wide[kind]}`).join(", ")}).
            Existing radiuses are kept unless you reset them.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Reason" htmlFor="reset-reason" className="min-w-64 flex-1">
              <input id="reset-reason" className="pr-input" value={resetReason} maxLength={500} onChange={(e) => setResetReason(e.target.value)} />
            </Field>
            <Button variant="secondary" onClick={() => reset.mutate()} loading={reset.isPending} disabled={resetReason.trim().length < 3 || dirty}>
              Reset these to the default
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
