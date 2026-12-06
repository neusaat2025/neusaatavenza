"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, API_BASE_URL } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { Button } from "@/components/ui/Button";

export type Header = { companyName: string; address: string; gstin: string; cin: string; phone: string; email: string; website: string; logoDataUrl?: string };
const empty: Header = { companyName: "", address: "", gstin: "", cin: "", phone: "", email: "", website: "" };

/**
 * The fields this form actually edits and submits.
 *
 * `logoDataUrl` is deliberately not one of them. The logo saves through its own
 * endpoint the moment it is chosen, so it is never an unsaved change — and it is
 * a base64 PNG, so putting it in the JSON body meant re-uploading a few hundred
 * kilobytes on every save of a text field. The server drops the key anyway
 * (`OrderDocumentSettings` does not declare it), so it was pure weight against
 * Fastify's 1 MiB body limit.
 */
export const FIELDS = ["companyName", "address", "gstin", "cin", "phone", "email", "website"] as const;

/**
 * Whether the form holds anything the server has not been told about yet.
 *
 * Exported and pure so it can be tested: the Save button was previously always
 * enabled, so "no changes" and "unsaved changes" looked identical and the only
 * way to know whether a save was needed was to press it.
 *
 * `saved` is undefined until the header has loaded, and nothing is unsaved
 * before there is something to compare against.
 */
export function headerChanged(form: Header, saved: Header | undefined): boolean {
  if (!saved) return false;
  return FIELDS.some(key => (form[key] ?? "") !== (saved[key] ?? ""));
}
export function OrderDocumentSettings() {
  const token = useAuthStore(s => s.accessToken);
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ["admin", "order-document"], queryFn: () => api<{ header: Header }>("/admin/order-document"), refetchOnWindowFocus: false });
  const [form, setForm] = useState<Header>(empty);
  const [error, setError] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (query.data) setForm(query.data.header); }, [query.data]);
  // Compared against what the server last returned, so ticking a value and
  // putting it back leaves the form clean. The logo is excluded: it saves on its
  // own and would otherwise read as a permanent unsaved change, because an
  // upload updates `form` without touching the cached header.
  const serverHeader = query.data?.header;
  const isDirty = headerChanged(form, serverHeader);

  const save = useMutation({
    // Only the seven fields. See `FIELDS`.
    mutationFn: () => api<{ header: Header }>("/admin/order-document", { method: "PUT", body: Object.fromEntries(FIELDS.map(key => [key, form[key] ?? ""])) }),
    onSuccess: data => { qc.setQueryData(["admin", "order-document"], data); setForm(p => ({ ...data.header, logoDataUrl: p.logoDataUrl })); setJustSaved(true); setError(""); },
    onError: err => setError(err.message),
  });
  // Clearing the error matters as much as clearing the saved notice: without it
  // a failure stays on screen while the person is already fixing what caused it.
  function change(key: keyof Header, value: string) { setForm(p => ({ ...p, [key]: value })); setJustSaved(false); setError(""); }
  async function logo(file?: File) {
    setUploading(true); setError("");
    try {
      if (file && (file.size > 2 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))) throw new Error("Choose a PNG, JPG or WebP image up to 2 MB.");
      const body = new FormData(); if (file) body.append("logo", file);
      const res = await fetch(`${API_BASE_URL}/admin/order-document/logo`, { method: file ? "POST" : "DELETE", headers: token ? { Authorization: `Bearer ${token}` } : undefined, credentials: "include", ...(file ? { body } : {}) });
      const data = await res.json(); if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not update logo");
      setForm(p => ({ ...p, logoDataUrl: data.logoDataUrl }));
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update logo"); }
    finally { setUploading(false); if (input.current) input.current.value = ""; }
  }
  return <section className="pr-panel p-5 space-y-4" aria-label="Order document header">
    <h2 className="text-lg font-semibold">Order document header</h2>
    <p className="text-sm">Company details printed at the top of Stockist order PDFs and images. Optional fields can be left blank if not applicable. New confirmations freeze these details; existing confirmed copies do not change. This is an order booking, not a tax invoice.</p>
    {query.isLoading ? <p>Loading document settings…</p> : query.error ? <p role="alert">{query.error.message} <button onClick={() => query.refetch()}>Retry</button></p> : <form className="space-y-4" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
      <div className="flex flex-wrap gap-3 items-center">
        {form.logoDataUrl && <img src={form.logoDataUrl} alt="Order document logo" className="max-h-20 max-w-64 object-contain bg-white p-2 rounded" />}
        <Button type="button" variant="secondary" disabled={uploading || save.isPending} onClick={() => input.current?.click()}>{uploading ? "Updating…" : "Upload document logo"}</Button>
        {form.logoDataUrl && <Button type="button" variant="ghost" disabled={uploading || save.isPending} onClick={() => logo()}>Remove logo</Button>}
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { if (e.target.files?.[0]) void logo(e.target.files[0]); }} />
      </div>
      <p className="text-xs">PNG, JPG or WebP, up to 2 MB. Logo changes save immediately and do not change the app icon.</p>
      <div className="grid gap-4 md:grid-cols-2">
        {([['companyName', 'Company / legal name', 120], ['phone', 'Contact number', 60], ['gstin', 'GSTIN (optional)', 15], ['cin', 'CIN (optional)', 21], ['email', 'Email (optional)', 160], ['website', 'Website (optional)', 160]] as const).map(([key, label, max]) => <label key={key} className="pr-field"><span className="pr-field-label">{label}</span><input className="pr-input" value={form[key]} maxLength={max} type={key === 'email' ? 'email' : 'text'} pattern={key === 'gstin' ? '[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][1-9A-Za-z][Zz][0-9A-Za-z]' : key === 'cin' ? '[LUlu][0-9]{5}[A-Za-z]{2}[0-9]{4}[A-Za-z]{3}[0-9]{6}' : undefined} title={key === 'gstin' ? '15-character GSTIN' : key === 'cin' ? '21-character CIN' : undefined} onChange={e => change(key, e.target.value)} /></label>)}
        <label className="pr-field md:col-span-2"><span className="pr-field-label">Company address</span><textarea className="pr-input" rows={3} maxLength={500} value={form.address} onChange={e => change('address', e.target.value)} /></label>
      </div>
      {error && <p role="alert" className="text-red-600">{error}</p>}{justSaved && !isDirty && <p role="status">Order header saved. It will be used on newly confirmed orders.</p>}
      <Button type="submit" disabled={save.isPending || uploading || !isDirty}>{save.isPending ? 'Saving…' : isDirty ? 'Save order header' : 'No changes'}</Button>
    </form>}
  </section>;
}
