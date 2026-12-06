"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSignature, Plus } from "lucide-react";
import { ModuleGuard } from "@/components/auth/ModuleGuard";
import { OfferModal } from "@/components/people/offer";
import { LoadError, Loading, Row, Table, muted } from "@/components/people/leave";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Pagination } from "@/components/ui/Pagination";
import { useToast } from "@/components/ui/Toast";
import { errorText, fmtDay } from "@/lib/hr";
import { useCompanyHr } from "@/lib/hrTools";
import { OFFER_LABEL, OFFER_STATUSES, OFFER_TONE, STAGE_LABEL, offers, type Offer } from "@/lib/lifecycle";
import { usePermStore } from "@/stores/permStore";

const PAGE = 50;
const money = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export default function OffersPage() {
  return <ModuleGuard module="hr_offers"><Body /></ModuleGuard>;
}

function Body() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const companyHr = useCompanyHr("hr_offers");
  const can = usePermStore((s) => s.can);
  const canWrite = can("hr_offers", "write"), canFull = can("hr_offers", "full");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Offer | "new" | null>(null);
  const list = useQuery({
    queryKey: ["offers", status, search, page], enabled: companyHr,
    queryFn: () => offers.list({ status: status || undefined, q: search.trim() || undefined, page, pageSize: PAGE }),
    placeholderData: (prev) => prev,
  });
  const act = useMutation({
    mutationFn: ({ offer, action }: { offer: Offer; action: "send" | "accepted" | "rejected" | "expire" | "revoke" }) =>
      action === "send" ? offers.send(offer.id) : action === "expire" ? offers.expire(offer.id) : action === "revoke" ? offers.revoke(offer.id) : offers.respond(offer.id, action),
    onSuccess: ({ offer }) => toast({
      title: `${offer.candidateName}: ${OFFER_LABEL[offer.status].toLowerCase()}`,
      description: offer.status === "accepted" && offer.onboarding ? "Onboarding has started for them." : undefined, tone: "success",
    }),
    onError: (e) => toast({ title: errorText(e), tone: "danger" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["offers"] }),
  });
  if (!companyHr) return <EmptyState Icon={FileSignature} title="Company admins and HR only" description="Ask your company admin for an offers role." />;
  const confirmThen = (text: string, run: () => void) => { if (window.confirm(text)) run(); };
  const by = list.data?.byStatus;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="People" title="Offer Letters" description="Offers to candidates. Recording an acceptance starts their onboarding." />
      {by && (
        <ul className="flex flex-wrap gap-2 text-sm" aria-label="Offers by status">
          {OFFER_STATUSES.map((s) => <li key={s}><Badge tone={OFFER_TONE[s]}>{OFFER_LABEL[s]}: {by[s]}</Badge></li>)}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <select aria-label="Status" className="pr-select max-w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All offers</option>
          {OFFER_STATUSES.map((s) => <option key={s} value={s}>{OFFER_LABEL[s]}</option>)}
        </select>
        <input type="search" aria-label="Search offers" placeholder="Candidate, email or position" className="pr-input max-w-xs" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        {canWrite && <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> New offer</Button>}
      </div>
      <p className="text-xs" style={muted}>To make an offer to an applicant, open their application in Recruitment and choose &quot;Make an offer&quot;.</p>
      {list.isError ? <LoadError error={list.error} /> : !list.data ? <Loading /> : list.data.items.length === 0 ? (
        <EmptyState Icon={FileSignature} title="No offers" description={status || search ? "Nothing matches these filters." : "Offers you make show here."} />
      ) : (
        <>
          <Table head={["Candidate", "Position", "CTC a year", "Joining", "Status", ""]}>
            {list.data.items.map((o) => (
              <Row key={o.id}>
                <td className="px-4 py-3"><div className="font-medium">{o.candidateName}</div><div className="text-xs" style={muted}>{o.candidateEmail}</div></td>
                <td className="px-4 py-3">{o.position}<div className="text-xs" style={muted}>{[o.department?.name, o.application ? `${o.application.job.code}` : null].filter(Boolean).join(" · ")}</div></td>
                <td className="px-4 py-3 tabular-nums">{money(o.offeredCtc)}</td>
                <td className="px-4 py-3">{o.joiningDate ? fmtDay(o.joiningDate) : "—"}{o.expiryDate && <div className="text-xs" style={muted}>Accept by {fmtDay(o.expiryDate)}</div>}</td>
                <td className="px-4 py-3">
                  <Badge tone={OFFER_TONE[o.status]} withIcon>{OFFER_LABEL[o.status]}</Badge>
                  {o.pastExpiry && <div className="mt-1 text-xs" style={{ color: "var(--pr-warning-600)" }}>Past its expiry day</div>}
                  {o.onboarding && <div className="mt-1 text-xs"><Link className="underline" href="/people/onboarding">Onboarding: {STAGE_LABEL[o.onboarding.stage]}</Link></div>}
                </td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap justify-end gap-2">
                    {canWrite && o.status === "draft" && <>
                      <Button size="sm" variant="secondary" onClick={() => setEditing(o)}>Edit</Button>
                      <Button size="sm" loading={act.isPending && act.variables?.offer.id === o.id} onClick={() => confirmThen(`Mark the offer to ${o.candidateName} as sent? It can no longer be changed.`, () => act.mutate({ offer: o, action: "send" }))}>Mark sent</Button>
                    </>}
                    {canWrite && o.status === "sent" && <>
                      <Button size="sm" onClick={() => confirmThen(`Record that ${o.candidateName} accepted? Their onboarding starts.`, () => act.mutate({ offer: o, action: "accepted" }))}>Accepted</Button>
                      <Button size="sm" variant="secondary" onClick={() => confirmThen(`Record that ${o.candidateName} declined?`, () => act.mutate({ offer: o, action: "rejected" }))}>Declined</Button>
                      {o.pastExpiry && <Button size="sm" variant="secondary" onClick={() => act.mutate({ offer: o, action: "expire" })}>Mark expired</Button>}
                    </>}
                    {canFull && (o.status === "draft" || o.status === "sent") && (
                      <Button size="sm" variant="ghost" onClick={() => confirmThen(`Revoke the offer to ${o.candidateName}?`, () => act.mutate({ offer: o, action: "revoke" }))}>Revoke</Button>
                    )}
                  </div>
                </td>
              </Row>
            ))}
          </Table>
          {list.data.total > PAGE && <Pagination page={page} pageCount={Math.ceil(list.data.total / PAGE)} onPageChange={setPage} totalItems={list.data.total} pageSize={PAGE} />}
        </>
      )}
      {editing && <OfferModal offer={editing === "new" ? null : editing} onClose={() => { setEditing(null); void qc.invalidateQueries({ queryKey: ["offers"] }); }} />}
    </div>
  );
}
