"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Clock3, LogOut, RefreshCw, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  fetchMyAccessStatus,
  logout,
  requestAccessRestoration,
  submitAccessAppeal,
} from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";

function when(value?: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function label(value?: string | null) {
  return (value ?? "pending").replaceAll("_", " ").toLowerCase().replace(/^./, (part) => part.toUpperCase());
}

export default function AccessStatusPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const auth = useAuthStore((state) => state);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const status = useQuery({
    queryKey: ["my-access-status"],
    queryFn: fetchMyAccessStatus,
    refetchInterval: 10_000,
  });
  const accessCase = status.data?.openRequest;
  const finalBlocked = accessCase?.status === "FINAL_BLOCKED" || accessCase?.finalDecision === "BLOCK";
  const currentStep = useMemo(
    () => accessCase?.reviewSteps?.find((step) => step.level === accessCase.currentStage),
    [accessCase],
  );
  const restoration = accessCase?.restorationRequests?.[0];

  useEffect(() => {
    if (!status.data?.user || status.data.user.complianceStatus !== "CLEAR") return;
    const current = useAuthStore.getState();
    if (current.user && current.accessToken) {
      current.setSession({ ...current.user, effectiveAccess: "full", complianceStatus: "CLEAR" }, current.accessToken);
    }
    router.replace("/dashboard");
  }, [status.data?.user, router]);

  const submit = useMutation({
    mutationFn: async () => {
      const trimmed = message.trim();
      if (trimmed.length < 10) throw new Error("Please enter at least 10 characters.");
      return finalBlocked ? requestAccessRestoration(trimmed) : submitAccessAppeal(trimmed);
    },
    onSuccess: async (result) => {
      setMessage("");
      setNotice("deduplicated" in result && result.deduplicated
        ? "Your open restoration request is already with HR."
        : finalBlocked ? "Your restoration request was sent for HR action." : "Your case update was submitted.");
      await queryClient.invalidateQueries({ queryKey: ["my-access-status"] });
    },
  });

  async function signOut() {
    await logout().catch(() => undefined);
    auth.clear();
    router.replace("/login");
  }

  if (status.isLoading) return <div className="mx-auto max-w-3xl py-16 text-center" role="status">Loading access case…</div>;
  if (status.isError || !status.data?.user) {
    return <div className="mx-auto max-w-xl py-16 text-center"><ShieldAlert className="mx-auto mb-4" /><h1 className="text-xl font-semibold">Access status unavailable</h1><p className="mt-2 text-sm text-(--pr-text-muted)">Please retry or sign out and sign in again.</p></div>;
  }

  const events = accessCase?.events ?? [];
  const appealUpdates = accessCase?.appeal?.updates ?? [];

  return (
    <div className="mx-auto max-w-4xl">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">
            <ShieldAlert size={14} /> Restricted access
          </div>
          <h1 className="text-2xl font-semibold">Your access review</h1>
          <p className="mt-1 text-sm text-(--pr-text-muted)">Operational screens remain unavailable while this case is reviewed or HRMS reactivation is pending.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => status.refetch()}><RefreshCw size={15} /> Refresh</Button>
          <Button variant="secondary" onClick={signOut}><LogOut size={15} /> Sign out</Button>
        </div>
      </header>

      <section className="pr-card grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
        <Fact title="Case" value={accessCase?.caseId ?? status.data.user.currentCaseId ?? "Pending assignment"} />
        <Fact title="Opened" value={when(accessCase?.createdAt ?? status.data.user.lockedAt)} />
        <Fact title="Status" value={label(accessCase?.status ?? status.data.user.complianceStatus)} />
        <Fact title="Current owner" value={finalBlocked ? "HR reactivation" : currentStep?.label ?? "Compliance team"} />
      </section>

      <div className="mt-5 grid gap-5 lg:grid-cols-[1.15fr_0.85fr]">
        <section className="pr-card p-5">
          <h2 className="font-semibold">Review and decision timeline</h2>
          <div className="mt-4 space-y-4">
            {events.length === 0 && <p className="text-sm text-(--pr-text-muted)">The review timeline will appear here as decisions are recorded.</p>}
            {events.map((event) => (
              <div key={event.id} className="flex gap-3 border-l-2 border-(--pr-border) pl-4">
                {event.type.includes("RESTORED") || event.type.includes("CLEAR") ? <CheckCircle2 size={17} className="mt-0.5 text-emerald-600" /> : <Clock3 size={17} className="mt-0.5 text-amber-600" />}
                <div><p className="text-sm font-medium">{event.title}</p>{event.detail && <p className="mt-0.5 text-sm text-(--pr-text-muted)">{event.detail}</p>}<time className="mt-1 block text-xs text-(--pr-text-muted)">{when(event.createdAt)}</time></div>
              </div>
            ))}
          </div>
        </section>

        <section className="pr-card p-5">
          <h2 className="font-semibold">Access state</h2>
          <dl className="mt-4 space-y-3 text-sm">
            <Row title="Compliance" value={label(status.data.user.complianceStatus)} />
            <Row title="Final Avenza decision" value={label(accessCase?.finalDecision ?? "Not decided")} />
            <Row title="HRMS deactivation" value={label(accessCase?.hrmsDeliveryStatus ?? "Not started")} />
            <Row title="HRMS employee" value={label(status.data.user.hrmsStatus ?? "Not linked")} />
            <Row title="Reactivation request" value={label(restoration?.hrmsApprovalStatus ?? restoration?.status ?? "Not raised")} />
            <Row title="Current HRMS step" value={restoration?.hrmsCurrentStep ?? "—"} />
          </dl>
          {accessCase?.hrmsDeliveryStatus === "FAILED" && <div className="mt-4 flex gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800"><AlertTriangle size={17} className="shrink-0" /> HRMS deactivation is pending retry. Your Avenza restriction remains active.</div>}
        </section>
      </div>

      {accessCase && (
        <section className="pr-card mt-5 p-5">
          <h2 className="font-semibold">{finalBlocked ? "Request access restoration" : accessCase.appeal ? "Add supporting information" : "Submit an appeal"}</h2>
          <p className="mt-1 text-sm text-(--pr-text-muted)">{finalBlocked ? "This notifies the HR coordinator. HR still raises and approves the formal reactivation request in HRMS." : "Updates are appended to the case and do not overwrite anything already submitted."}</p>
          {accessCase.appeal?.message && <div className="mt-4 rounded-lg bg-(--pr-surface-raised) p-3 text-sm"><strong>Original appeal:</strong> {accessCase.appeal.message}<div className="mt-1 text-xs text-(--pr-text-muted)">{when(accessCase.appeal.submittedAt)}</div>{appealUpdates.map((update, index) => <div className="mt-3 border-t border-(--pr-border) pt-3" key={`${update.submittedAt}-${index}`}><strong>Update:</strong> {update.message}<div className="mt-1 text-xs text-(--pr-text-muted)">{when(update.submittedAt)}</div></div>)}</div>}
          <textarea className="pr-input mt-4 min-h-28 w-full" value={message} onChange={(event) => setMessage(event.target.value)} placeholder={finalBlocked ? "Explain why access restoration should be considered…" : "Add context or supporting information…"} disabled={submit.isPending || Boolean(finalBlocked && restoration && ["REQUESTED", "HR_PENDING"].includes(restoration.status))} />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button loading={submit.isPending} onClick={() => submit.mutate()} disabled={message.trim().length < 10 || Boolean(finalBlocked && restoration && ["REQUESTED", "HR_PENDING"].includes(restoration.status))}>{finalBlocked ? "Request restoration" : "Submit update"}</Button>
            {notice && <p className="text-sm text-emerald-700">{notice}</p>}
            {submit.error && <p className="text-sm text-red-700">{submit.error.message}</p>}
          </div>
        </section>
      )}
    </div>
  );
}

function Fact({ title, value }: { title: string; value: string }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-(--pr-text-muted)">{title}</dt><dd className="mt-1 text-sm font-medium">{value}</dd></div>;
}

function Row({ title, value }: { title: string; value: string }) {
  return <div className="flex justify-between gap-4"><dt className="text-(--pr-text-muted)">{title}</dt><dd className="text-right font-medium">{value}</dd></div>;
}
