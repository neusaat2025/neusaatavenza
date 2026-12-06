"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, Save, ShieldAlert, ShieldCheck, UserRoundCheck } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { ApiError } from "@/lib/apiClient";
import { fetchComplianceReviewSettings, updateComplianceReviewSettings, updateStrikeLimit, type StrikeLimit } from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";

function describe(role: string) {
  return role.replaceAll("_", " ").replace(/^./, (part) => part.toUpperCase());
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError && error.details && typeof error.details === "object") {
    const detail = error.details as { message?: string };
    if (detail.message) return detail.message;
  }
  return error instanceof Error ? error.message : "Could not save the review flow.";
}

export default function ComplianceReviewSettingsPage() {
  const user = useAuthStore((state) => state.user);
  const canRead = user?.role === "admin" || user?.role === "super_admin";
  const canManage = user?.role === "super_admin";
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const query = useQuery({ queryKey: ["compliance-review-settings"], queryFn: fetchComplianceReviewSettings, enabled: canRead });
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [finalAdminId, setFinalAdminId] = useState("");

  useEffect(() => {
    if (!query.data) return;
    setReviewerIds(query.data.review.reviewerIds);
    setFinalAdminId(query.data.review.finalAdminId ?? "");
  }, [query.data]);

  const reviewers = query.data?.users ?? [];
  const maxLevels = query.data?.review.maxIntermediateReviewers ?? 2;
  const finalAdmins = reviewers.filter((person) => person.role === "admin" || person.role === "super_admin");
  const eligibleIntermediate = reviewers.filter((person) => person.id !== finalAdminId);
  const saved = query.data?.review;
  const isDirty = Boolean(saved && (finalAdminId !== (saved.finalAdminId ?? "") || reviewerIds.join("|") !== saved.reviewerIds.join("|")));
  const hasValidFinal = finalAdmins.some((person) => person.id === finalAdminId);

  const mutation = useMutation({
    mutationFn: () => updateComplianceReviewSettings({ reviewerIds, finalAdminId }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["compliance-review-settings"] });
      toast({ tone: "success", title: "Review flow saved", description: `New cases will use the updated chain of up to ${result.review.maxIntermediateReviewers + 2} reviewers.` });
    },
    onError: (error) => toast({ tone: "danger", title: "Couldn't save review flow", description: errorMessage(error) }),
  });

  const flow = useMemo(() => [
    { title: "Immediate manager", detail: "Automatically assigned from the rep's reporting line." },
    ...reviewerIds.map((id, index) => {
      const person = reviewers.find((candidate) => candidate.id === id);
      return { title: `Compliance reviewer ${index + 1}`, detail: person ? `${person.name} · ${describe(person.role)}` : "Not selected" };
    }),
    { title: "Final administrator", detail: finalAdmins.find((person) => person.id === finalAdminId)?.name ?? "Select a final administrator" },
  ], [reviewerIds, reviewers, finalAdmins, finalAdminId]);

  function changeIntermediate(index: number, value: string) {
    setReviewerIds((current) => {
      const next = [...current];
      if (!value) next.splice(index, 1);
      else next[index] = value;
      return [...new Set(next)].slice(0, maxLevels);
    });
  }

  if (!canRead) return <div className="space-y-6"><h1 className="pr-page-title">Compliance review flow</h1><EmptyState Icon={ShieldAlert} title="No access" description="Only Admin and Super Admin users can view this configuration." /></div>;
  if (query.isLoading) return <Skeleton className="h-80" />;

  return (
    <div className="space-y-6">
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">Settings <span className="pr-eyebrow-dot-accent" aria-hidden /> Access governance</div>
          <h1 className="pr-page-title">Compliance review flow</h1>
          <p className="pr-page-copy text-sm">Keep every access case short and accountable: direct manager, up to {maxLevels} optional compliance reviewers, and one final administrator.</p>
        </div>
        <Badge tone="brand" withIcon>{canManage ? "Super Admin controls" : "Read only"}</Badge>
      </div>

      <div className="rounded-[var(--pr-radius-md)] border p-4 text-sm" style={{ borderColor: "color-mix(in srgb, var(--pr-warning-500) 45%, var(--pr-border))", background: "var(--pr-warning-subtle)", color: "var(--pr-warning-600)" }}>
        Changes affect only cases opened after saving. Existing cases retain their already materialized reviewer chain.
      </div>

      {query.data && <StrikeLimitPanel key={query.data.strikes.limit} strikes={query.data.strikes} canManage={canManage} />}

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="pr-panel space-y-5 p-5">
          <div className="flex items-center gap-2"><ShieldCheck size={18} style={{ color: "var(--pr-brand-600)" }} /><h2 className="text-base font-semibold">Reviewer assignment</h2></div>
          <div className="rounded-[var(--pr-radius-md)] border p-4" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
            <div className="flex items-center gap-2"><UserRoundCheck size={16} /><strong className="text-sm">1. Immediate manager</strong></div>
            <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>Always assigned first from the rep’s reporting line. This keeps normal cases out of a long central approval queue.</p>
          </div>

          {Array.from({ length: maxLevels }, (_, index) => (
            <label key={index} className="block text-sm font-medium">
              {`Optional compliance reviewer ${index + 1}`}
              <select className="pr-input mt-2 w-full" value={reviewerIds[index] ?? ""} disabled={!canManage} onChange={(event) => changeIntermediate(index, event.target.value)}>
                <option value="">No additional reviewer</option>
                {eligibleIntermediate.filter((person) => !reviewerIds.includes(person.id) || person.id === reviewerIds[index]).map((person) => <option key={person.id} value={person.id}>{person.name} · {describe(person.role)}</option>)}
              </select>
            </label>
          ))}

          <label className="block text-sm font-medium">
            2. Final administrator
            <select className="pr-input mt-2 w-full" value={finalAdminId} disabled={!canManage} onChange={(event) => { setFinalAdminId(event.target.value); setReviewerIds((current) => current.filter((id) => id !== event.target.value)); }}>
              <option value="">Select final administrator</option>
              {finalAdmins.map((person) => <option key={person.id} value={person.id}>{person.name} · {describe(person.role)}</option>)}
            </select>
            <span className="mt-1 block text-xs font-normal" style={{ color: "var(--pr-text-secondary)" }}>Only this assigned person can Clear or Block a case at the final stage.</span>
          </label>

          {canManage && <div className="flex items-center gap-3 pt-1"><Button onClick={() => mutation.mutate()} loading={mutation.isPending} disabled={!isDirty || !hasValidFinal}><Save size={14} /> Save review flow</Button>{!hasValidFinal && <span className="text-xs text-red-700">Choose an active final administrator to save.</span>}</div>}
          {!canManage && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Only Super Admins can change the review flow.</p>}
        </div>

        <aside className="pr-card-glass p-5">
          <h2 className="font-semibold">New-case path</h2>
          <div className="mt-4 space-y-3">
            {flow.map((step, index) => <div key={`${step.title}-${index}`}><div className="flex items-center gap-2"><span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-(--pr-brand-subtle) text-xs font-semibold text-(--pr-brand-700)">{index + 1}</span><strong className="text-sm">{step.title}</strong></div><p className="ml-8 mt-1 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{step.detail}</p>{index < flow.length - 1 && <ArrowDown size={14} className="ml-1 mt-2 text-(--pr-text-muted)" />}</div>)}
          </div>
          <p className="mt-5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>At most {maxLevels + 2} approval stages, including the direct manager and final administrator.</p>
        </aside>
      </section>
    </div>
  );
}

function StrikeLimitPanel({ strikes, canManage }: { strikes: StrikeLimit; canManage: boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [value, setValue] = useState(String(strikes.limit));
  const limit = Number(value);
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= strikes.max;
  const save = useMutation({
    mutationFn: () => updateStrikeLimit(limit),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["compliance-review-settings"] });
      toast({ tone: "success", title: "Account lock limit saved" });
    },
    onError: (error) => toast({ tone: "danger", title: "Couldn't save the limit", description: errorMessage(error) }),
  });
  return (
    <form className="pr-panel space-y-3 p-5" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <label htmlFor="strike-limit" className="block text-base font-semibold">Strikes before an account locks</label>
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-28 shrink-0">
          <input id="strike-limit" type="number" min={1} max={strikes.max} step={1} required className="pr-input" value={value} disabled={!canManage} aria-describedby="strike-limit-help" onChange={(event) => setValue(event.target.value)} />
        </div>
        {canManage && <Button type="submit" loading={save.isPending} disabled={!valid || limit === strikes.limit}><Save size={14} /> Save limit</Button>}
      </div>
      <p id="strike-limit-help" className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        Choose 1 to {strikes.max}. A strike stops counting after 90 days. Saving does not lock or unlock anyone. The new limit applies the next time somebody gets a strike.
      </p>
    </form>
  );
}
