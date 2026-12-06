"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, ShieldAlert, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { fetchAiAvailabilityPolicy, updateAiAvailabilityPolicy } from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";

export default function AiAvailabilitySettingsPage() {
  const user = useAuthStore((state) => state.user);
  const canRead = user?.role === "admin" || user?.role === "super_admin";
  const canManage = user?.role === "super_admin";
  const qc = useQueryClient();
  const { toast } = useToast();
  const query = useQuery({ queryKey: ["admin", "ai-policy"], queryFn: fetchAiAvailabilityPolicy, enabled: canRead });
  const enabled = query.data?.ai.enabled ?? false;
  const update = useMutation({
    mutationFn: (next: boolean) => updateAiAvailabilityPolicy(next),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "ai-policy"], data);
      toast({ tone: "success", title: data.ai.enabled ? "AI enabled" : "AI disabled", description: data.ai.enabled ? "Roles with My Agent access can use AI again." : "AI is now unavailable across web and mobile." });
    },
    onError: (error) => toast({ tone: "danger", title: "Couldn't update AI availability", description: error instanceof Error ? error.message : "Request failed" }),
  });

  if (!canRead) return <div className="space-y-6"><h1 className="pr-page-title">AI availability</h1><EmptyState Icon={ShieldAlert} title="No access" description="Only Admin and Super Admin users can view AI availability." /></div>;
  if (query.isLoading) return <Skeleton className="h-64" />;

  return <div className="space-y-6">
    <div className="pr-page-header">
      <div className="space-y-2"><div className="pr-eyebrow">Settings <span className="pr-eyebrow-dot-accent" aria-hidden /> Tenant controls</div><h1 className="pr-page-title">AI availability</h1><p className="pr-page-copy text-sm">A tenant-wide master switch. My Agent RBAC applies only after this switch is on.</p></div>
      <Badge tone={enabled ? "success" : "neutral"} withIcon>{enabled ? "Enabled" : "Disabled"}</Badge>
    </div>
    <section className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="pr-panel space-y-5 p-5">
        <div className="flex items-center gap-2"><Sparkles size={18} style={{ color: "var(--pr-brand-600)" }} /><h2 className="text-base font-semibold">Tenant AI master switch</h2></div>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>When disabled, AI navigation, model setup/downloads, local inference, embedded assistants, web insight generation, and AI knowledge sync are unavailable for every role. Visits, DCRs, expenses, attendance, and offline sync continue with manual behavior.</p>
        <label className="flex items-center gap-3 select-none"><button type="button" role="switch" aria-checked={enabled} disabled={!canManage || update.isPending} onClick={() => update.mutate(!enabled)} className="relative h-6 w-11 shrink-0 rounded-full transition-colors focus:outline-none focus-visible:ring-2 disabled:opacity-50" style={{ background: enabled ? "var(--pr-brand-500)" : "var(--pr-border)" }}><span className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform" style={{ transform: enabled ? "translateX(20px)" : "translateX(0)" }} /></button><span className="text-sm">Enable AI for this tenant</span></label>
        {!canManage && <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>Only Super Admins can change this setting.</p>}
      </div>
      <aside className="pr-card-glass space-y-3 p-5"><Bot size={20} style={{ color: "var(--pr-brand-600)" }} /><h2 className="font-semibold">Shutdown behavior</h2><p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Connected mobiles refresh promptly. Offline mobiles fail closed after 15 minutes. Downloads stop and loaded models unload, while completed model files stay on the device for a later re-enable.</p><p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>Policy version {query.data?.ai.policyVersion ?? 0}. Each change is audited and notifies tenant users.</p></aside>
    </section>
  </div>;
}
