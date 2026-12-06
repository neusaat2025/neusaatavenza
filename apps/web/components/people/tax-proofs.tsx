"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoadError, Loading, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import { documents } from "@/lib/hrTools";
import { formSections, myTax, rupee, tax, type Declaration, type Proof, type Regime } from "@/lib/tax";

const TONE = { pending: "info", approved: "success", rejected: "danger" } as const;
const LABEL = { pending: "Waiting", approved: "Accepted", rejected: "Not accepted" } as const;

/**
 * HRMS tax proofs: the employee adds them to their own declaration, with one
 * of their own documents; HR accepts or rejects each one.
 */
export function ProofList({ declaration, own, regime, canReview = false }: { declaration: Declaration; own: boolean; regime?: Regime; canReview?: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ["tax-proofs", own ? "mine" : "hr", declaration.id];
  const q = useQuery({ queryKey: key, queryFn: () => (own ? myTax.proofsOf(declaration.id) : tax.proofsOf(declaration.id)) });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const review = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "approved" | "rejected" }) => tax.reviewProof(id, status),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: key }); toast({ title: "Proof reviewed", tone: "success" }); },
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  const open = async (p: Proof) => {
    setError(null);
    try { await documents.open(p.document!.id, own); } catch (e) { setError(errorText(e, "The file could not be opened.")); }
  };
  return (
    <section aria-label="Proofs" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Proofs</h3>
        {own && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>Add proof</Button>}
      </div>
      <FormError message={error} />
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.items.length === 0 ? <p className="text-xs" style={muted}>No proofs yet.</p> : (
        <ul className="space-y-1.5">
          {q.data.items.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md p-2 text-sm" style={{ background: "var(--pr-surface-2)" }}>
              <span>
                <span className="font-medium">{p.section}</span> · <span className="tabular-nums">{rupee(p.amount)}</span>
                {p.description && <span style={muted}> · {p.description}</span>}
                <span className="block text-xs" style={muted}>Added {fmtDay(p.createdAt)}{p.reviewer ? `, reviewed by ${p.reviewer}` : ""}{p.remarks ? `: ${p.remarks}` : ""}</span>
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {p.document && <Button size="sm" variant="ghost" onClick={() => void open(p)}>Open {p.document.fileName}</Button>}
                <Badge tone={TONE[p.status]} withIcon>{LABEL[p.status]}</Badge>
                {canReview && p.status === "pending" && (
                  <>
                    <Button size="sm" variant="secondary" aria-label={`Accept proof ${p.section}`} loading={review.isPending} onClick={() => review.mutate({ id: p.id, status: "approved" })}>Accept</Button>
                    <Button size="sm" variant="ghost" aria-label={`Reject proof ${p.section}`} onClick={() => review.mutate({ id: p.id, status: "rejected" })}>Reject</Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {adding && <AddProof declaration={declaration} regime={regime} onClose={() => { setAdding(false); void qc.invalidateQueries({ queryKey: key }); }} />}
    </section>
  );
}

function AddProof({ declaration, regime, onClose }: { declaration: Declaration; regime?: Regime; onClose: () => void }) {
  const { toast } = useToast();
  const sections = formSections(regime);
  const [section, setSection] = useState(sections[0]?.code ?? "Other");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const docs = useQuery({ queryKey: ["hr", "documents", "mine"], queryFn: () => documents.list(null) });
  const save = useMutation({
    mutationFn: async () => {
      let doc = documentId || undefined;
      if (file) {
        // A new file becomes one of their tax documents, as in My HR Profile.
        const body = new FormData();
        body.append("title", `Tax proof ${section} FY ${declaration.financialYear}`);
        body.append("category", "tax");
        body.append("expiresAt", "");
        body.append("file", file);
        doc = (await documents.add(null, body)).document.id;
      }
      return myTax.addProof({ declarationId: declaration.id, section, amount: Number(amount) || 0, ...(description.trim() ? { description: description.trim() } : {}), ...(doc ? { documentId: doc } : {}) });
    },
    onSuccess: () => { toast({ title: "Proof added", tone: "success" }); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Add a proof for FY ${declaration.financialYear}`} protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Section" htmlFor="proof-section" required>
            <select id="proof-section" className="pr-select" value={section} onChange={(e) => setSection(e.target.value)}>
              {sections.map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}
              <option value="Other">Other</option>
            </select>
          </Field>
          <Field label="Amount (₹)" htmlFor="proof-amount" required>
            <input id="proof-amount" type="number" min={0} required className="pr-input" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        </div>
        <Field label="Description" htmlFor="proof-description">
          <input id="proof-description" className="pr-input" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="For example: LIC premium receipt" />
        </Field>
        <Field label="One of your documents" htmlFor="proof-doc" hint="Or upload a new file below.">
          <select id="proof-doc" className="pr-select" value={documentId} disabled={!!file} onChange={(e) => setDocumentId(e.target.value)}>
            <option value="">None</option>
            {(docs.data?.items ?? []).map((d) => <option key={d.id} value={d.id}>{d.title} ({d.fileName})</option>)}
          </select>
        </Field>
        <Field label="Upload a file" htmlFor="proof-file" hint="PDF or image. It is also kept under your documents.">
          <input id="proof-file" type="file" accept="application/pdf,image/*" className="pr-input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending}>Add proof</Button>
        </div>
      </form>
    </Modal>
  );
}
