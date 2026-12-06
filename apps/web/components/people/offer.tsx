"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { errorText } from "@/lib/hr";
import { breakdownText, breakdownTotal, lifecycleOptions, offers, parseBreakdown, type LifecycleModule, type Offer, type Person } from "@/lib/lifecycle";

/** Somebody from the company, found by name or code, through the module's own options. */
export function PersonPicker({ module, id, label, value, onChange, empty, employed = false, hint, initial }: {
  module: LifecycleModule; id: string; label: string; value: string; onChange: (v: string) => void; empty: string; employed?: boolean; hint?: string; initial?: Person | null;
}) {
  const [search, setSearch] = useState("");
  const q = useQuery({ queryKey: ["lifecycle-options", module, search, employed], queryFn: () => lifecycleOptions(module, search, employed) });
  const people = [...(initial && !q.data?.people.some((p) => p.id === initial.id) ? [initial] : []), ...(q.data?.people ?? [])];
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label={`Find ${label.toLowerCase()}`} htmlFor={`${id}-search`}><input id={`${id}-search`} type="search" className="pr-input" placeholder="Name or employee ID" value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
      <Field label={label} htmlFor={id} hint={hint}>
        <select id={id} className="pr-select" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{empty}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.employeeCode ? ` (${p.employeeCode})` : ""}</option>)}
        </select>
      </Field>
    </div>
  );
}

export interface OfferSeed { applicationId: string; candidateName: string; candidateEmail: string; position: string; departmentId: string | null; expectedCtc: number | null }

/** A new offer (on its own, or from an application), or a draft being edited. */
export function OfferModal({ offer, seed, onClose }: { offer: Offer | null; seed?: OfferSeed; onClose: (saved?: Offer) => void }) {
  const options = useQuery({ queryKey: ["lifecycle-options", "hr-offers", "", false], queryFn: () => lifecycleOptions("hr-offers") });
  const [f, setF] = useState({
    candidateName: offer?.candidateName ?? seed?.candidateName ?? "", candidateEmail: offer?.candidateEmail ?? seed?.candidateEmail ?? "",
    position: offer?.position ?? seed?.position ?? "", departmentId: offer?.department?.id ?? seed?.departmentId ?? "",
    offeredCtc: offer ? String(offer.offeredCtc) : seed?.expectedCtc ? String(seed.expectedCtc) : "",
    joiningDate: offer?.joiningDate ?? "", expiryDate: offer?.expiryDate ?? "",
    breakdown: offer ? breakdownText(offer.ctcBreakdown) : "", termsConditions: offer?.termsConditions ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const parsed = parseBreakdown(f.breakdown);
  const total = "value" in parsed ? breakdownTotal(parsed.value) : null;
  const save = useMutation({
    mutationFn: () => {
      if ("error" in parsed) throw new Error(parsed.error);
      return offers.save(offer?.id ?? null, {
        ...(offer ? {} : seed ? { applicationId: seed.applicationId } : {}),
        candidateName: f.candidateName.trim(), candidateEmail: f.candidateEmail.trim(), position: f.position.trim(), departmentId: f.departmentId || null,
        offeredCtc: Number(f.offeredCtc), joiningDate: f.joiningDate || null, expiryDate: f.expiryDate || null,
        ctcBreakdown: parsed.value, termsConditions: f.termsConditions,
      });
    },
    onSuccess: ({ offer: saved }) => onClose(saved),
  });
  const input = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} htmlFor={`offer-${k}`} required={props.required}><input id={`offer-${k}`} className="pr-input" value={f[k]} onChange={set(k)} {...props} /></Field>
  );
  return (
    <Modal open onClose={() => onClose()} title={offer ? `Edit the offer to ${offer.candidateName}` : seed ? `Offer to ${seed.candidateName}` : "New offer"} maxWidth={720} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error, save.error instanceof Error ? save.error.message : undefined) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          {input("candidateName", "Candidate", { required: true, maxLength: 200 })}
          {input("candidateEmail", "Email", { required: true, type: "email", maxLength: 255 })}
          {input("position", "Position", { required: true, maxLength: 200 })}
          <Field label="Department" htmlFor="offer-departmentId">
            <select id="offer-departmentId" className="pr-select" value={f.departmentId} onChange={set("departmentId")}>
              <option value="">None</option>
              {(options.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </Field>
          {input("offeredCtc", "CTC a year (₹)", { required: true, type: "number", min: 0, step: "0.01" })}
          {input("joiningDate", "Joining day", { type: "date" })}
          {input("expiryDate", "Accept by", { type: "date", max: f.joiningDate || undefined })}
        </div>
        <Field label="Breakdown (optional, one component a line)" htmlFor="offer-breakdown" hint={total !== null && total > 0 ? `Adds up to ₹${total.toLocaleString("en-IN")} a year${f.offeredCtc && Number(f.offeredCtc) !== total ? `; the CTC is ₹${Number(f.offeredCtc).toLocaleString("en-IN")}` : ""}` : "Basic: 210000"}>
          <textarea id="offer-breakdown" className="pr-input min-h-20 font-mono text-sm" placeholder={"Basic: 210000\nHRA: 84000\nSpecial allowance: 126000"} value={f.breakdown} onChange={set("breakdown")} />
        </Field>
        {"error" in parsed && <p className="text-xs" style={{ color: "var(--pr-danger-600)" }}>{parsed.error}</p>}
        <Field label="Terms and conditions" htmlFor="offer-terms"><textarea id="offer-terms" className="pr-input min-h-24" maxLength={20000} value={f.termsConditions} onChange={set("termsConditions")} /></Field>
        <p className="text-xs" style={muted}>The offer is saved as a draft. Send it to the candidate yourself, then choose &quot;Mark sent&quot;: after that it can no longer be changed.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={"error" in parsed}>{offer ? "Save draft" : "Create draft"}</Button>
        </div>
      </form>
    </Modal>
  );
}
