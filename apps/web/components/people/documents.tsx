"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, Plus } from "lucide-react";
import { SelectInput, TextInput, type FormValues } from "@/components/people/fields";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import { CATEGORY_LABEL, documents, fileSize, type DocumentCategory, type HrDocument } from "@/lib/hrTools";

const categories = Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label }));

/**
 * Documents on one person's record. `userId` null means the signed-in person's
 * own (My HR profile); otherwise HR looking at somebody's record.
 */
export function DocumentsPanel({ userId, canAdd, canVerify, canDelete, myId }: {
  userId: string | null; canAdd: boolean; canVerify: boolean; canDelete: boolean; myId?: string;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const own = userId === null;
  const key = ["hr", "documents", userId ?? "mine"];
  const q = useQuery({ queryKey: key, queryFn: () => documents.list(userId) });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<HrDocument | null>(null);
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["hr", "documents"] }),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
  });
  const openFile = (d: HrDocument) => documents.open(d.id, own).catch((e) => toast({ title: errorText(e), tone: "danger" }));

  return (
    <section aria-label="Documents" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Documents</h2>
        {canAdd && <Button size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus size={14} aria-hidden /> Add document</Button>}
      </div>
      {q.isError ? <LoadError error={q.error} /> : !q.data ? <Loading /> : q.data.items.length === 0 ? (
        <p className="text-sm" style={muted}>{own ? "Add copies of your ID, certificates and letters for HR to check." : "No documents yet."}</p>
      ) : (
        <Table head={["Document", "Type", "Expires", "Status", ""]}>
          {q.data.items.map((d) => {
            const expired = d.expiresAt && d.expiresAt < new Date().toISOString().slice(0, 10);
            return (
              <Row key={d.id}>
                <td className="px-4 py-3">
                  <button type="button" className="inline-flex items-center gap-1 font-medium hover:underline" onClick={() => openFile(d)} aria-label={`Open ${d.title}`}>
                    {d.title} <ExternalLink size={12} aria-hidden />
                  </button>
                  <div className="text-xs" style={muted}>{d.fileName}, {fileSize(d.fileSize)}</div>
                </td>
                <td className="px-4 py-3">{CATEGORY_LABEL[d.category]}</td>
                <td className="px-4 py-3" style={expired ? { color: "var(--pr-danger-600)" } : undefined}>{d.expiresAt ? `${fmtDay(d.expiresAt)}${expired ? " (expired)" : ""}` : "—"}</td>
                <td className="px-4 py-3">{d.isVerified ? <Badge tone="success" withIcon>Verified</Badge> : <Badge tone="warning">Not checked yet</Badge>}</td>
                <td className="whitespace-nowrap px-4 py-3 text-right">
                  <span className="inline-flex gap-2">
                    {canVerify && d.userId !== myId && (
                      <Button size="sm" variant={d.isVerified ? "ghost" : "secondary"} disabled={act.isPending}
                        aria-label={`${d.isVerified ? "Undo verification of" : "Verify"} ${d.title}`}
                        onClick={() => act.mutate(() => documents.edit(d.id, false, { isVerified: !d.isVerified }))}>
                        {d.isVerified ? "Undo" : <><CheckCircle2 size={14} aria-hidden /> Verify</>}
                      </Button>
                    )}
                    {(canDelete || (own && !d.isVerified)) && (
                      <Button size="sm" variant="ghost" aria-label={`Remove ${d.title}`} onClick={() => setRemoving(d)}>Remove</Button>
                    )}
                  </span>
                </td>
              </Row>
            );
          })}
        </Table>
      )}
      {adding && <AddDocument userId={userId} onClose={() => setAdding(false)} />}
      {removing && (
        <Modal open onClose={() => setRemoving(null)} title={`Remove ${removing.title}?`} description="The file is deleted and cannot be brought back.">
          <div className="flex justify-end gap-2">
            <Button variant="secondary" data-modal-close>Cancel</Button>
            <Button variant="destructive" loading={act.isPending} onClick={() => act.mutate(() => documents.remove(removing.id, own), { onSuccess: () => setRemoving(null) })}>Remove</Button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function AddDocument({ userId, onClose }: { userId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<FormValues>({ title: "", category: "identity", expiresAt: "" });
  const [file, setFile] = useState<File | null>(null);
  const set = (key: string, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const save = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.append("title", form.title ?? "");
      body.append("category", form.category as DocumentCategory);
      body.append("expiresAt", form.expiresAt ?? "");
      body.append("file", file!);
      return documents.add(userId, body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["hr", "documents"] });
      toast({ title: "Document added", tone: "success" });
      onClose();
    },
  });
  return (
    <Modal open onClose={onClose} title="Add document" description="PDF, JPG, PNG or WebP, up to 10 MB." protectUnsaved>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="space-y-4">
        <FormError message={save.isError ? errorText(save.error) : null} />
        <TextInput form={form} set={set} name="title" label="Title" required placeholder="For example PAN card" />
        <SelectInput form={form} set={set} name="category" label="Type" options={categories} />
        <TextInput form={form} set={set} name="expiresAt" label="Expires on" type="date" hint="For passports, licences and contracts. HR sees what is about to expire." />
        <Field label="File" htmlFor="doc-file" required>
          <input id="doc-file" type="file" required accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!file}>Add</Button>
        </div>
      </form>
    </Modal>
  );
}
