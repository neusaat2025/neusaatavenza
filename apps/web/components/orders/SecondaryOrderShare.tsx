"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, apiBlob } from "@/lib/apiClient";
import { Button } from "@/components/ui/Button";
export function SecondaryOrderShare({ id, orderNumber, phone, enabled, canShare = false }: { id: string; orderNumber: string; phone?: string | null; enabled: boolean; canShare?: boolean }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const history = useQuery({ queryKey: ["secondary-order-history", id, busy, error], queryFn: () => api<{ items: { id: string; action: string; actorName: string; revision?: number; createdAt: string }[] }>(`/secondary-orders/${id}/history`), enabled });
  function save(file: File) { const url = URL.createObjectURL(file); const a = document.createElement("a"); a.href = url; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  async function files(format: "pdf" | "png", share: boolean) {
    setBusy(true); setError("");
    try {
      const info = await api<{ pages: number; pageCount?: number; orderNumber: string; suggestedFilenames?: { pdf: string; images: string[] } }>(`/secondary-orders/${id}/document?format=info`);
      const files: File[] = [];
      for (let page = 1; page <= (format === "pdf" ? 1 : info.pages); page++) {
        const blob = await apiBlob(`/secondary-orders/${id}/document?format=${format}&page=${page}`);
        const name = format === "pdf" ? info.suggestedFilenames?.pdf : info.suggestedFilenames?.images?.[page - 1];
        files.push(new File([blob], name ?? `${info.orderNumber || orderNumber}-booking-copy${format === "png" ? `-p${page}` : ""}.${format}`, { type: blob.type }));
      }
      if (share && navigator.canShare?.({ files })) {
        await api(`/secondary-orders/${id}/share-events`, { method: "POST", body: { action: "share_opened", format } });
        try { await navigator.share({ files, title: `${info.orderNumber || orderNumber} booking copy` }); }
        catch (e) { if (e instanceof DOMException && e.name === "AbortError") return; files.forEach(save); setError("File sharing is unavailable in this browser. Attach the downloaded copy manually."); }
      } else files.forEach(save);
    } catch (e) { if (!(e instanceof DOMException && e.name === "AbortError")) setError(e instanceof Error ? e.message : "Could not generate copy"); }
    finally { setBusy(false); }
  }
  if (!enabled) return null;
  let number = (phone ?? "").replace(/\D/g, ""); if (number.length === 10) number = `91${number}`;
  return <div className="space-y-2"><div className="flex flex-wrap gap-2">
    {canShare && <Button disabled={busy} onClick={() => void files("pdf", true)}>Share with Stockist</Button>}
    <Button variant="secondary" disabled={busy} onClick={() => void files("pdf", false)}>Download PDF</Button>
    <Button variant="secondary" disabled={busy} onClick={() => void files("png", false)}>Download images</Button>
    {canShare && <Button variant="secondary" disabled={busy} onClick={() => void files("pdf", true)}>Share PDF</Button>}
    {canShare && <Button variant="secondary" disabled={busy} onClick={() => void files("png", true)}>Share images</Button>}
    {canShare && /^[1-9][0-9]{9,14}$/.test(number) && <a target="_blank" rel="noreferrer" onClick={() => { void api(`/secondary-orders/${id}/share-events`, { method: "POST", body: { action: "share_opened", format: "whatsapp" } }).catch(() => setError("Chat opened, but the share-open event could not be recorded.")); }} href={`https://wa.me/${number}?text=${encodeURIComponent(`Order ${orderNumber} — please find the attached order booking copy.`)}`}>Open Stockist WhatsApp</a>}
    {canShare && <Button variant="ghost" onClick={async () => { try { await api(`/secondary-orders/${id}/share-events`, { method: "POST", body: { action: "marked_shared" } }); setError("Marked as shared by you."); } catch (e) { setError(e instanceof Error ? e.message : "Could not record sharing"); } }}>I have shared this order</Button>}
  </div><p className="text-sm">Select the Stockist when sharing a file, or download and attach it in their chat. Opening WhatsApp does not mark it delivered.</p>{error && <p role="status">{error}</p>}<details><summary>Confirmation & sharing history</summary>{history.error && <p>Could not load history. Reopen to retry.</p>}{history.data?.items.map(e => <p key={e.id}>{e.action.replaceAll("_", " ")} · {e.actorName}{e.revision != null ? ` · revision ${e.revision}` : ""} · {new Date(e.createdAt).toLocaleString()}</p>)}</details></div>;
}
