"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, ShieldAlert, ShieldCheck, Save } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { api, ApiError } from "@/lib/apiClient";
import { fetchOrderOtpSetting, updateOrderOtpSetting } from "@/lib/api";
import { useAuthStore } from "@/stores/authStore";
import { ClientLocationPanel } from "@/components/settings/ClientLocationPanel";

interface Security {
  sessionTimeoutMinutes: number;
}

const TIMEOUT_OPTIONS = [
  { value: "0", label: "Off — never sign out idle users" },
  { value: "15", label: "15 minutes" },
  { value: "30", label: "30 minutes" },
  { value: "60", label: "1 hour" },
  { value: "120", label: "2 hours" },
  { value: "240", label: "4 hours" },
  { value: "480", label: "8 hours" },
];

function errorMessage(error: unknown) {
  if (error instanceof ApiError && error.details && typeof error.details === "object") {
    const details = error.details as { error?: { fieldErrors?: Record<string, string[]> } };
    const fieldErrors = details.error?.fieldErrors;
    if (fieldErrors) {
      const first = Object.entries(fieldErrors).find(([, messages]) => messages.length > 0);
      if (first) return first[1][0];
    }
  }
  return error instanceof Error ? error.message : "Request failed";
}

export default function SecuritySettingsPage() {
  const qc = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const { toast } = useToast();
  const canRead = user?.role === "admin" || user?.role === "super_admin";
  const canManage = user?.role === "super_admin";

  const [timeout, setTimeoutValue] = useState("0");

  const query = useQuery({
    queryKey: ["admin", "security"],
    queryFn: () => api<{ security: Security }>("/admin/security"),
    enabled: canRead,
  });

  useEffect(() => {
    if (query.data?.security) setTimeoutValue(String(query.data.security.sessionTimeoutMinutes));
  }, [query.data]);

  const savedValue = String(query.data?.security?.sessionTimeoutMinutes ?? 0);
  const isDirty = timeout !== savedValue;

  const save = useMutation({
    mutationFn: () =>
      api<{ security: Security }>("/admin/security", {
        method: "PUT",
        body: { sessionTimeoutMinutes: Number(timeout) },
      }),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "security"], data);
      qc.invalidateQueries({ queryKey: ["session-config"] });
      toast({ tone: "success", title: "Security settings saved", description: "Session timeout updated for this tenant." });
    },
    onError: (err) => {
      toast({ tone: "danger", title: "Couldn't save", description: errorMessage(err) });
    },
  });

  /**
   * Whether an order needs the customer's confirmation code to leave draft.
   *
   * Lives on this page because it is the same kind of control as the session
   * timeout — a company-wide rule, readable by an admin so it is not invisible to
   * the people running the tenant, writable only by a super admin. That split
   * matters more here than for a timeout: this is a control over whether a
   * control exists, so the person it constrains should not be able to lift it.
   */
  const otpQuery = useQuery({
    queryKey: ["admin", "order-otp"],
    queryFn: fetchOrderOtpSetting,
    enabled: canRead,
  });
  const otpEnabled = otpQuery.data?.orderOtp.enabled ?? false;
  const providerIssue = otpQuery.data?.orderOtp.providerIssue ?? null;

  const saveOtp = useMutation({
    mutationFn: (enabled: boolean) => updateOrderOtpSetting(enabled),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "order-otp"], data);
      toast({
        tone: "success",
        title: data.orderOtp.enabled ? "Customer confirmation is on" : "Customer confirmation is off",
        description: data.orderOtp.enabled
          ? "Orders now need a code from the customer to leave draft."
          : "Orders can be advanced from draft without a customer code.",
      });
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't save", description: errorMessage(err) }),
  });

  const selectedLabel = useMemo(
    () => TIMEOUT_OPTIONS.find((o) => o.value === timeout)?.label ?? "—",
    [timeout],
  );

  if (!canRead) {
    return (
      <div className="space-y-6">
        <h1 className="pr-page-title">Security</h1>
        <EmptyState
          Icon={ShieldAlert}
          title="No access"
          description="Only Admin and Super Admin users can view security settings."
        />
      </div>
    );
  }

  if (query.isLoading) return <Skeleton className="h-72" />;

  return (
    <div className="space-y-6">
      <div className="pr-page-header">
        <div className="space-y-2">
          <div className="pr-eyebrow">
            Settings
            <span className="pr-eyebrow-dot-accent" aria-hidden />
            Security &amp; sessions
          </div>
          <h1 className="pr-page-title">Security</h1>
          <p className="pr-page-copy text-sm">
            Control how the web console handles inactive sessions for this tenant.
          </p>
        </div>
        <Badge tone="brand" withIcon>
          {user?.role === "super_admin" ? "Super Admin" : "Admin"}
        </Badge>
      </div>

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="pr-panel space-y-4 p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} aria-hidden style={{ color: "var(--pr-brand-600)" }} />
            <h2 className="text-base font-semibold">Session timeout</h2>
          </div>
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            Automatically sign out users on the web after a period of inactivity. A short
            warning appears one minute before sign-out. This does not affect the mobile app.
          </p>

          <Field
            htmlFor="session-timeout"
            label="Idle timeout"
            hint={canManage ? undefined : "Only Super Admins can change this value."}
          >
            <Select
              id="session-timeout"
              options={TIMEOUT_OPTIONS}
              value={timeout}
              onChange={setTimeoutValue}
              disabled={!canManage}
              aria-label="Idle session timeout"
            />
          </Field>

          {canManage && (
            <div className="flex items-center gap-3 pt-1">
              <Button onClick={() => save.mutate()} loading={save.isPending} disabled={!isDirty}>
                <Save size={14} />
                Save changes
              </Button>
              {isDirty && (
                <span className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                  Unsaved changes
                </span>
              )}
            </div>
          )}
        </div>

        <div className="pr-panel space-y-4 p-5 lg:col-span-2">
          <div className="flex items-center gap-2">
            <MessageSquare size={18} aria-hidden style={{ color: "var(--pr-brand-600)" }} />
            <h2 className="text-base font-semibold">Customer confirmation for orders</h2>
          </div>
          <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
            When this is on, moving a primary or secondary order out of draft sends a
            one-time code by SMS to the customer&rsquo;s own mobile number, and the order
            advances only once that code is entered. The code goes to the number on the
            stockist or chemist record &mdash; it cannot be redirected, and nobody
            placing the order can see it.
          </p>

          {/* Switched on and unusable are different facts, and an admin who cannot
              see the difference will switch it on and then wonder why every order
              is stuck in draft. */}
          {providerIssue && (
            <p
              className="rounded-[var(--pr-radius-md)] border p-3 text-sm"
              style={{
                borderColor: "color-mix(in srgb, var(--pr-warning-500) 45%, var(--pr-border))",
                background: "var(--pr-warning-subtle)",
                color: "var(--pr-warning-600)",
              }}
            >
              {providerIssue} Until that is fixed, orders cannot leave draft while this is on.
            </p>
          )}

          <label className="flex items-center gap-3 select-none">
            <button
              type="button"
              role="switch"
              aria-checked={otpEnabled}
              disabled={!canManage || saveOtp.isPending || otpQuery.isLoading}
              onClick={() => saveOtp.mutate(!otpEnabled)}
              className="relative h-6 w-11 shrink-0 rounded-full transition-colors focus:outline-none focus-visible:ring-2 disabled:opacity-50"
              style={{ background: otpEnabled ? "var(--pr-brand-500)" : "var(--pr-border)" }}
            >
              <span
                className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform"
                style={{ transform: otpEnabled ? "translateX(20px)" : "translateX(0)" }}
              />
            </button>
            <span className="text-sm">
              Require an SMS code from the customer before an order leaves draft
            </span>
          </label>

          {!canManage && (
            <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
              Only Super Admins can change this setting.
            </p>
          )}
        </div>

        <TeamScopePanel />

        <ClientLocationPanel />

        <aside className="pr-card-glass space-y-3 p-5">
          <h3 className="text-sm font-semibold">Current policy</h3>
          <div className="rounded-[var(--pr-radius-md)] border p-4" style={{ borderColor: "var(--pr-border)" }}>
            <p className="text-xs uppercase tracking-wide" style={{ color: "var(--pr-text-muted)" }}>
              Web idle timeout
            </p>
            <p className="mt-1 text-lg font-semibold">{selectedLabel}</p>
          </div>
          <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            Setting a timeout reduces the risk of unattended sessions being misused on shared
            or field devices.
          </p>
        </aside>
      </section>
    </div>
  );
}

/**
 * Whether managers also see the headquarters their team works in (doctor and
 * chemist lists, stock, coverage). Their team's own activity follows the
 * reporting line either way. Admins and the owner can change it.
 */
function TeamScopePanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useQuery({ queryKey: ["admin", "team-scope"], queryFn: () => api<{ managersSeeTeamHeadquarters: boolean }>("/admin/team-scope") });
  const on = q.data?.managersSeeTeamHeadquarters ?? false;
  const save = useMutation({
    mutationFn: (value: boolean) => api<{ managersSeeTeamHeadquarters: boolean }>("/admin/team-scope", { method: "PUT", body: { managersSeeTeamHeadquarters: value } }),
    onSuccess: (data) => {
      qc.setQueryData(["admin", "team-scope"], data);
      toast({
        tone: "success",
        title: data.managersSeeTeamHeadquarters ? "Managers now see their team's headquarters" : "Managers see only their own headquarters",
        description: "Managers see the change the next time a page loads.",
      });
    },
    onError: (err) => toast({ tone: "danger", title: "Couldn't save", description: errorMessage(err) }),
  });
  return (
    <div className="pr-panel space-y-4 p-5 lg:col-span-2">
      <div className="flex items-center gap-2">
        <ShieldCheck size={18} aria-hidden style={{ color: "var(--pr-brand-600)" }} />
        <h2 className="text-base font-semibold">Managers and their team&rsquo;s headquarters</h2>
      </div>
      <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        Managers always see the visits, reports, expenses and leave of everyone below them. When this is on, they
        also see the headquarters those people work in: doctor, chemist and stockist lists, stock and coverage.
        When it is off, they see only the headquarters they hold or head themselves.
      </p>
      <label className="flex items-center gap-3 select-none">
        <button
          type="button" role="switch" aria-checked={on} disabled={save.isPending || q.isLoading}
          onClick={() => save.mutate(!on)}
          className="relative h-6 w-11 shrink-0 rounded-full transition-colors focus:outline-none focus-visible:ring-2 disabled:opacity-50"
          style={{ background: on ? "var(--pr-brand-500)" : "var(--pr-border)" }}
        >
          <span className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform" style={{ transform: on ? "translateX(20px)" : "translateX(0)" }} />
        </button>
        <span className="text-sm">Managers see the headquarters their team works in</span>
      </label>
    </div>
  );
}
