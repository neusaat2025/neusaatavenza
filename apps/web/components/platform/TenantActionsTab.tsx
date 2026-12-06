"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { Card } from "@/components/ui/Card";
import { useToast } from "@/components/ui/Toast";
import { PlatformApiError, fmtDate, platformApi, platformDownload, type TenantDetail } from "@/lib/platform";

export function TenantActionsTab({ detail }: { detail: TenantDetail }) {
  const t = detail.tenant;
  const qc = useQueryClient();
  const { toast } = useToast();
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState<{ email: string; link: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmCode, setConfirmCode] = useState("");
  const [deleteReason, setDeleteReason] = useState("");
  const [exportOpen, setExportOpen] = useState(false);
  const [exportReason, setExportReason] = useState("");
  const router = useRouter();

  const done = (d: TenantDetail, title: string) => {
    qc.setQueryData(["platform", "tenant", t.id], d);
    void qc.invalidateQueries({ queryKey: ["platform", "tenants"] });
    toast({ title, tone: "success" });
  };
  const onError = (e: unknown) => setError(e instanceof PlatformApiError ? e.message : "Something went wrong.");

  const suspend = useMutation({
    mutationFn: () => platformApi<TenantDetail>(`/tenants/${t.id}/suspend`, { method: "POST", body: { reason } }),
    onSuccess: (d) => { done(d, "Organisation suspended"); setSuspendOpen(false); setReason(""); },
    onError,
  });
  const reactivate = useMutation({
    mutationFn: () => platformApi<TenantDetail>(`/tenants/${t.id}/reactivate`, { method: "POST", body: {} }),
    onSuccess: (d) => done(d, "Organisation reactivated"),
    onError,
  });
  const extend = useMutation({
    mutationFn: () => platformApi<TenantDetail>(`/tenants/${t.id}/extend`, { method: "POST", body: { validUntil } }),
    onSuccess: (d) => { done(d, "Validity extended"); setValidUntil(""); },
    onError,
  });
  const resend = useMutation({
    mutationFn: () => platformApi<{ user: { email: string }; inviteLink: string }>(`/tenants/${t.id}/resend-invite`, { method: "POST", body: {} }),
    onSuccess: (r) => { setInvite({ email: r.user.email, link: r.inviteLink }); setCopied(false); toast({ title: "Invitation queued", tone: "success" }); },
    onError,
  });

  const remove = useMutation({
    mutationFn: () => platformApi<{ name: string; people: number; files: number; leftovers: string[] }>(`/tenants/${t.id}`, {
      method: "DELETE", body: { confirm: confirmCode, reason: deleteReason },
    }),
    onSuccess: (r) => {
      qc.removeQueries({ queryKey: ["platform", "tenant", t.id] });
      void qc.invalidateQueries({ queryKey: ["platform", "tenants"] });
      toast({
        title: `${r.name} deleted`,
        description: r.leftovers.length
          ? `Some files could not be removed (${r.leftovers.length}). See the audit log and DEPLOY.md.`
          : `${r.people} people and ${r.files} files removed.`,
        tone: r.leftovers.length ? "warning" : "success",
      });
      router.push("/platform/tenants");
    },
    onError,
  });

  const exportData = useMutation({
    mutationFn: () => platformDownload(`/tenants/${t.id}/export`, { reason: exportReason }, `${t.slug}-data.zip`),
    onSuccess: () => { setExportOpen(false); setExportReason(""); toast({ title: "Export downloaded", description: "It holds identity and bank numbers in full. Send it to the customer securely.", tone: "success" }); },
    onError,
  });

  const inactive = t.status === "suspended" || t.status === "expired";

  return (
    <div className="space-y-5">
      <FormError message={error} />

      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-semibold">{inactive ? "Access is blocked" : "Suspend access"}</h3>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          {inactive
            ? `This organisation is ${t.status}. Nobody can sign in or use the app. Their data is kept.`
            : "Blocks every user of this organisation immediately and signs them out. Data is kept and access returns when you reactivate."}
        </p>
        {inactive ? (
          <Button loading={reactivate.isPending} onClick={() => { setError(null); reactivate.mutate(); }}>Reactivate</Button>
        ) : (
          <Button variant="destructive" onClick={() => { setError(null); setSuspendOpen(true); }}>Suspend organisation</Button>
        )}
      </Card>

      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-semibold">Extend or renew</h3>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Currently paid until {fmtDate(t.validUntil)}. The end date is the last paid day and counts in full. An expired organisation becomes active again, and renewal reminders start over for the new date.</p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="New end date" htmlFor="x-valid"><input id="x-valid" type="date" className="pr-input" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
          <Button disabled={!validUntil} loading={extend.isPending} onClick={() => { setError(null); extend.mutate(); }}>Extend</Button>
        </div>
      </Card>

      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-semibold">First admin invitation</h3>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Sends a new link to the organisation&apos;s first admin to choose a password. Use it if the first email was lost.</p>
        <Button variant="secondary" loading={resend.isPending} onClick={() => { setError(null); resend.mutate(); }}>Resend invitation</Button>
        {invite && (
          <div className="space-y-2 text-sm">
            <p>Queued for <strong>{invite.email}</strong>. You can also share this link (valid for 7 days):</p>
            <div className="flex gap-2">
              <input readOnly className="pr-input" value={invite.link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
              <Button type="button" variant="secondary" onClick={async () => { await navigator.clipboard.writeText(invite.link); setCopied(true); }}>
                {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-semibold">Export all data</h3>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          A ZIP with one spreadsheet (CSV) per table: people, field and HR records, payroll and settings. Passwords and sign-in tokens are left out;
          identity and bank numbers are included in full. Uploaded files are not included. Each export is recorded in the audit log.
        </p>
        <Button variant="secondary" onClick={() => { setError(null); setExportReason(""); setExportOpen(true); }}>Export data</Button>
      </Card>

      <Modal open={exportOpen} onClose={() => setExportOpen(false)} title={`Export ${t.name}'s data`} description="The file holds personal data. Send it only to the customer, by a secure route.">
        <form onSubmit={(e) => { e.preventDefault(); setError(null); exportData.mutate(); }} className="space-y-4">
          <FormError message={error} />
          <Field label="Reason" htmlFor="e-reason" required hint="Saved in the audit log, for example the customer's request.">
            <input id="e-reason" className="pr-input" required minLength={3} maxLength={500} value={exportReason} onChange={(e) => setExportReason(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setExportOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={exportReason.trim().length < 3} loading={exportData.isPending}>Download</Button>
          </div>
        </form>
      </Modal>

      {inactive && (
        <Card className="space-y-3 p-5">
          <h3 className="text-sm font-semibold">Delete organisation</h3>
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Removes this organisation and everything in it for good: people, field and HR records, payroll, documents and files.
            It cannot be undone, and the data stays in backups only until they expire. Give the customer their export first.
          </p>
          <Button variant="destructive" onClick={() => { setError(null); setConfirmCode(""); setDeleteReason(""); setDeleteOpen(true); }}>Delete organisation</Button>
        </Card>
      )}

      <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title={`Delete ${t.name} for good?`} description="Everything this organisation holds is removed. This cannot be undone.">
        <form onSubmit={(e) => { e.preventDefault(); setError(null); remove.mutate(); }} className="space-y-4">
          <FormError message={error} />
          <Field label={`Type the organisation code, ${t.slug}, to confirm`} htmlFor="d-code" required>
            <input id="d-code" className="pr-input" autoComplete="off" value={confirmCode} onChange={(e) => setConfirmCode(e.target.value)} />
          </Field>
          <Field label="Reason" htmlFor="d-reason" required hint="Saved in the audit log.">
            <input id="d-reason" className="pr-input" required minLength={3} maxLength={500} value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setDeleteOpen(false)}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={confirmCode.trim() !== t.slug || deleteReason.trim().length < 3} loading={remove.isPending}>Delete for good</Button>
          </div>
        </form>
      </Modal>

      <Modal open={suspendOpen} onClose={() => setSuspendOpen(false)} title={`Suspend ${t.name}?`} description="Everyone is signed out and blocked until you reactivate.">
        <form onSubmit={(e) => { e.preventDefault(); setError(null); suspend.mutate(); }} className="space-y-4">
          <Field label="Reason" htmlFor="s-reason" required hint="Saved in the audit log. Not shown to the customer.">
            <input id="s-reason" className="pr-input" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setSuspendOpen(false)}>Cancel</Button>
            <Button type="submit" variant="destructive" loading={suspend.isPending}>Suspend</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
