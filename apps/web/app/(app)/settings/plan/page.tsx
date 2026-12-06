"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Lock } from "lucide-react";
import { api, ApiError } from "@/lib/apiClient";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/components/ui/Toast";
import { paidUntil, whenText } from "@/lib/renewal";

interface PlanFeature { key: string; name: string; group: string; product: "sfa" | "hrms"; description: string; included: boolean; mobile: boolean; available: boolean }
interface Subscription {
  status: "trial" | "active" | "suspended" | "expired";
  plan: { key: string; name: string } | null;
  validUntil: string | null;
  /** Counted in the company's time zone; 0 is the last paid day. */
  daysLeft: number | null;
  /** Who to contact to renew, when the deployment sets one. */
  renewContact: string | null;
  seats: { used: number; max: number | null; minBillable: number; freeWarehouse: number };
  features: PlanFeature[];
}


export default function MyPlanPage() {
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["admin", "subscription"], queryFn: () => api<{ subscription: Subscription | null }>("/admin/subscription") });
  const [request, setRequest] = useState<{ key?: string; name?: string } | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: () => api("/admin/feature-requests", { method: "POST", body: { featureKey: request?.key, message } }),
    onSuccess: () => { setRequest(null); setMessage(""); toast({ title: "Request sent", description: "The Neusaat team will get back to you.", tone: "success" }); },
    onError: (e) => setError(e instanceof ApiError ? e.message : "Could not send the request."),
  });

  const sub = q.data?.subscription;
  if (q.isError) return <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load your plan.</div>;
  if (!q.data) return <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>;
  if (!sub) return <p className="text-sm">Plan details are not available.</p>;

  const groups = new Map<string, PlanFeature[]>();
  for (const f of sub.features) {
    const label = `${f.product === "sfa" ? "Field force" : "HR"} · ${f.group}`;
    groups.set(label, [...(groups.get(label) ?? []), f]);
  }
  const seatPct = sub.seats.max ? Math.min(100, Math.round((sub.seats.used / sub.seats.max) * 100)) : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="My plan and features"
        description="What your organisation has today. To add something, send a request and the Neusaat team will reply."
        actions={<Button variant="secondary" onClick={() => { setError(null); setRequest({}); }}>Request a change</Button>}
      />

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="p-5">
          <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Plan</div>
          <div className="mt-1 text-xl font-semibold">{sub.plan?.name ?? "All features"}</div>
          <div className="mt-2 flex items-center gap-2 text-sm">
            <Badge tone={sub.status === "active" ? "success" : sub.status === "trial" ? "info" : "warning"} withIcon>{sub.status}</Badge>
            <span style={{ color: "var(--pr-text-secondary)" }}>{sub.validUntil ? `Paid until ${paidUntil(sub.validUntil)}` : "No end date"}</span>
          </div>
          {sub.daysLeft !== null && sub.daysLeft >= 0 && sub.daysLeft <= 30 && (
            <p className="mt-3 text-sm" style={{ color: sub.daysLeft <= 7 ? "var(--pr-danger)" : "var(--pr-text-secondary)" }}>
              Ends {whenText(sub.daysLeft)}. After that nobody can sign in until it is renewed; your data is kept.
              {" "}To renew, contact {sub.renewContact ?? "your Neusaat Avenza account manager"}.
            </p>
          )}
        </Card>
        <Card className="p-5 md:col-span-2">
          <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Users</div>
          <div className="mt-1 text-xl font-semibold tabular-nums">{sub.seats.used}{sub.seats.max !== null ? ` of ${sub.seats.max}` : ""}</div>
          {sub.seats.max !== null && (
            <div className="mt-3 h-2 overflow-hidden rounded-full" style={{ background: "var(--pr-surface-raised)" }} role="progressbar" aria-valuenow={seatPct} aria-valuemin={0} aria-valuemax={100} aria-label="Seats used">
              <div className="h-full rounded-full" style={{ width: `${seatPct}%`, background: seatPct >= 90 ? "var(--pr-warning-500)" : "var(--pr-brand-500)" }} />
            </div>
          )}
          <p className="mt-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            {sub.seats.max === null ? "No user limit." : seatPct >= 90 ? "You are close to your user limit. Ask for more seats before inviting more people." : "Seats are available."}
          </p>
        </Card>
      </div>

      {[...groups].map(([group, features]) => (
        <section key={group} aria-label={group} className="pr-panel">
          <h2 className="border-b px-4 py-3 text-sm font-semibold" style={{ borderColor: "var(--pr-border)" }}>{group}</h2>
          <ul>
            {features.map((f) => (
              <li key={f.key} className="flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                <span aria-hidden style={{ color: f.included ? "var(--pr-success-600)" : "var(--pr-text-muted)" }}>{f.included ? <Check size={18} /> : <Lock size={16} />}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{f.name} <span className="sr-only">{f.included ? "included" : "not included"}</span></div>
                  <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{f.description}{f.product === "hrms" ? (f.mobile ? " Each person's own part is also in the phone app." : " Web only.") : ""}</p>
                </div>
                {f.included
                  ? <Badge tone="success">{f.available ? "Included" : "Included, coming soon"}</Badge>
                  : <Button size="sm" variant="secondary" onClick={() => { setError(null); setRequest({ key: f.key, name: f.name }); }}>Request</Button>}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <Modal open={!!request} onClose={() => setRequest(null)} title={request?.name ? `Request ${request.name}` : "Request a change"} description="Tell us what you need, for example a feature, more users, or a longer validity." protectUnsaved>
        <form onSubmit={(e) => { e.preventDefault(); setError(null); send.mutate(); }} className="space-y-4">
          <FormError message={error} />
          <Field label="Message" htmlFor="req-msg" required>
            <textarea id="req-msg" className="pr-textarea" rows={4} required minLength={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" data-modal-close>Cancel</Button>
            <Button type="submit" loading={send.isPending}>Send request</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
